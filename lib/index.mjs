import "@deepseek-ai/dsh-settings";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import z from "@deepseek-ai/schemastery";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import crypto, { createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
//#region src/config-fields.ts
/**
* Configuration field definitions for the DSH proxy bridge plugin.
*
* @module @painclown/dsh-proxy-bridge/config-fields
*/
/** The bridge's user-settings namespace. */
const SETTINGS_NAMESPACE = "proxy-bridge";
/** Default port the bridge listens on. */
const DEFAULT_PORT = 3083;
/** Default DSH port to forward to. */
const DEFAULT_DSH_PORT = 3080;
/** Default cookie name. */
const DEFAULT_COOKIE_NAME = "dsh_bridge_auth";
/**
* The configuration schema.
*
* Note: deliberately NOT using schemastery's `.volatile()` modifier on these
* fields. `.volatile()` resolves a field to a live getter/accessor object
* (`{ get, [cosmokit.volatile.write] }`) instead of a plain value — fine for
* fields meant to be read reactively, but it breaks plain consumers like
* `scrypt(password, ...)` which require an actual string and blow up with
* "the password argument must be of type string ... Received an instance of
* Object". These are ordinary static plugin config fields, so plain
* `.default(...)` is correct here.
*/
const BridgeConfig = z.object({
	/** Whether the bridge listener is active. */
	enabled: z.boolean().default(false),
	/** Port to bind on (0.0.0.0). */
	port: z.natural().min(1).max(65535).default(DEFAULT_PORT),
	/** The loopback DSH web server port to forward to. */
	dshPort: z.natural().min(1).max(65535).default(DEFAULT_DSH_PORT),
	/** Optional password for the bridge's session gate. Empty = no password. */
	password: z.string().default(""),
	/** Cookie name for the bridge session. */
	cookieName: z.string().default(DEFAULT_COOKIE_NAME),
	/** Cookie lifetime in days. */
	cookieMaxAgeDays: z.natural().min(1).max(365).default(30),
	/** DSH browser-session secret (base64url) for auto-injecting DSH auth cookies. */
	dshSecret: z.string().default(""),
	/** Whether the ingress is encrypted (self TLS or a declared trusted terminator); adds `Secure` to cookies. */
	secureCookies: z.boolean().default(false),
	/** Whether to enable self-signed TLS (HTTPS listener). */
	tlsEnabled: z.boolean().default(false),
	/** Days for the self-signed certificate validity. */
	tlsDays: z.natural().min(1).max(3650).default(365),
	/** Hosts to include in the self-signed certificate SAN. */
	tlsHosts: z.array(z.string()).default([]),
	/** LAN CIDRs that may be treated as trusted. */
	lanCidrs: z.array(z.string()).default([]),
	/** Whether LAN/loopback sources may skip the gateway login (explicit opt-in). */
	lanPasswordless: z.boolean().default(false),
	/** WebSocket upgrade path whitelist (empty = allow all). */
	wsPaths: z.array(z.string()).default(["/api/remote.mux"]),
	pathRewrites: z.array(z.tuple([z.string(), z.string()])).default([["/sidebar/api/", "/api/"]])
});
//#endregion
//#region src/auth.ts
/**
* Authentication primitives for the proxy bridge: source-IP classification
* (loopback / lan / internet), HMAC-signed session cookies, and an in-memory
* per-source login rate limiter.
*
* @module @painclown/dsh-proxy-bridge/auth
*/
const DEFAULT_LAN_CIDRS = [
	"10.0.0.0/8",
	"172.16.0.0/12",
	"192.168.0.0/16",
	"169.254.0.0/16"
];
/** Parse a dotted-quad IPv4 string to its 32-bit integer, or undefined. */
function parseIpv4(text) {
	const parts = text.split(".");
	if (parts.length !== 4) return void 0;
	let out = 0;
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part)) return void 0;
		const byte = Number(part);
		if (byte > 255) return void 0;
		out = out << 8 | byte;
	}
	return out >>> 0;
}
/** Parse `a.b.c.d/len` into a Cidr, or undefined on malformed input. */
function parseCidr(text) {
	const slash = text.indexOf("/");
	const addrText = slash === -1 ? text : text.slice(0, slash);
	const prefixText = slash === -1 ? "32" : text.slice(slash + 1);
	const addr = parseIpv4(addrText);
	if (addr === void 0) return void 0;
	if (!/^\d{1,2}$/.test(prefixText)) return void 0;
	const prefix = Number(prefixText);
	if (prefix < 0 || prefix > 32) return void 0;
	return {
		addr,
		prefix
	};
}
/** Whether a 32-bit IPv4 address falls inside one CIDR range. */
function inCidr(ip, cidr) {
	if (cidr.prefix === 0) return true;
	const mask = cidr.prefix === 32 ? 4294967295 : 4294967295 << 32 - cidr.prefix >>> 0;
	return (ip & mask) === (cidr.addr & mask);
}
function normalizeAddress(raw) {
	const value = raw.trim();
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value);
	if (mapped !== null) return mapped[1];
	return value;
}
/**
* Classify a source address into one of the three trust tiers.
*/
function classifySource(remoteAddress, lanCidrs = DEFAULT_LAN_CIDRS) {
	const address = normalizeAddress(remoteAddress ?? "");
	if (address === "") return "internet";
	const ipv4 = parseIpv4(address);
	if (ipv4 !== void 0) {
		if (ipv4 >>> 24 === 127) return "loopback";
		for (const cidrText of lanCidrs) {
			const cidr = parseCidr(cidrText);
			if (cidr !== void 0 && inCidr(ipv4, cidr)) return "lan";
		}
		return "internet";
	}
	if (address === "::1") return "loopback";
	if (inIpv6LinkLocal(address)) return "lan";
	return "internet";
}
function inIpv6LinkLocal(address) {
	const match = /^([0-9a-fA-F]{1,4}):/.exec(address);
	if (match === null) return false;
	return (Number.parseInt(match[1], 16) & 65472) === 65152;
}
function base64url$1(input) {
	return input.toString("base64url");
}
/**
* Issue a signed session cookie value: `payload.signature`.
*/
function signCookie(secret, expiresMs, epoch = 0, sid) {
	const claims = sid === void 0 ? {
		exp: expiresMs,
		epoch
	} : {
		exp: expiresMs,
		epoch,
		sid
	};
	const payload = base64url$1(Buffer.from(JSON.stringify(claims)));
	return `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
}
/**
* Verify a cookie's signature, expiry, and epoch.
* @returns the claims it carries, or undefined when invalid.
*/
function verifySession(secret, value, now, epoch = 0) {
	if (value === void 0) return void 0;
	const dot = value.indexOf(".");
	if (dot === -1) return void 0;
	const payload = value.slice(0, dot);
	const sig = value.slice(dot + 1);
	const expected = createHmac("sha256", secret).update(payload).digest();
	let actual;
	try {
		actual = Buffer.from(sig, "base64url");
	} catch {
		return;
	}
	if (expected.length !== actual.length) return void 0;
	if (!timingSafeEqual(expected, actual)) return void 0;
	try {
		const decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
		if (typeof decoded.exp !== "number" || decoded.exp <= now) return void 0;
		const cookieEpoch = typeof decoded.epoch === "number" ? decoded.epoch : 0;
		if (cookieEpoch !== epoch) return void 0;
		return {
			exp: decoded.exp,
			epoch: cookieEpoch,
			...typeof decoded.sid === "string" ? { sid: decoded.sid } : {}
		};
	} catch {
		return;
	}
}
/** A token bucket limiter keyed by source address. */
var RateLimiter = class RateLimiter {
	maxTokens;
	windowMs;
	static MAX_BUCKETS = 1e4;
	buckets = /* @__PURE__ */ new Map();
	nextPruneAt = 0;
	constructor(maxTokens, windowMs) {
		this.maxTokens = maxTokens;
		this.windowMs = windowMs;
	}
	/**
	* Attempt to consume one token for `key`.
	* @returns true when allowed, false when rate-limited.
	*/
	allow(key) {
		const now = Date.now();
		if (now >= this.nextPruneAt) {
			this.prune(now);
			this.nextPruneAt = now + this.windowMs;
		}
		const existing = this.buckets.get(key);
		if (existing !== void 0 && existing.resetAt > now) {
			if (existing.tokens <= 0) return false;
			existing.tokens -= 1;
			return true;
		}
		if (existing === void 0 && this.buckets.size >= RateLimiter.MAX_BUCKETS) this.evictSoonestToExpire();
		this.buckets.set(key, {
			tokens: this.maxTokens - 1,
			resetAt: now + this.windowMs
		});
		return true;
	}
	prune(now = Date.now()) {
		for (const [key, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(key);
	}
	evictSoonestToExpire() {
		const target = Math.floor(RateLimiter.MAX_BUCKETS * .9);
		const byExpiry = [...this.buckets.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt);
		for (const [key] of byExpiry.slice(0, Math.max(0, this.buckets.size - target))) this.buckets.delete(key);
	}
};
//#endregion
//#region src/state.ts
/**
* Persistent runtime state for the proxy bridge: the cookie-signing secret and
* the scrypt password hash. Lives in `~/.dsh/proxy-bridge/state.json` (0600).
*
* @module @painclown/dsh-proxy-bridge/state
*/
/** The state directory: `~/.dsh/proxy-bridge`. */
function stateDir(home = homedir()) {
	return join(home, ".dsh", "proxy-bridge");
}
const STATE_FILENAME = "state.json";
function deriveKey(password, salt, keylen) {
	return new Promise((resolve, reject) => {
		scrypt(password, salt, keylen, (error, derived) => {
			if (error !== null) reject(error);
			else resolve(derived);
		});
	});
}
/**
* Whether a password is present and passes scrypt verification.
*/
async function verifyPassword(state, password) {
	if (state.password === void 0) return false;
	const { hash, salt } = state.password;
	try {
		const expected = Buffer.from(hash, "hex");
		const actual = await deriveKey(password, Buffer.from(salt, "hex"), expected.length);
		return expected.length === actual.length && timingSafeEqual(expected, actual);
	} catch {
		return false;
	}
}
/**
* Set (or clear) the password, re-salted on every write. Bumps the session
* epoch so every previously issued session dies immediately.
*/
async function setPassword(state, password) {
	const base = {
		cookieSecret: state.cookieSecret,
		sessionEpoch: state.sessionEpoch + 1
	};
	if (password === void 0) return base;
	const salt = randomBytes(16);
	const hash = await deriveKey(password, salt, 64);
	return {
		...base,
		password: {
			hash: hash.toString("hex"),
			salt: salt.toString("hex")
		}
	};
}
/**
* Record a session id as revoked.
*/
function revokeSession(state, sid, expiresMs, now = Date.now()) {
	const revoked = {};
	for (const [id, exp] of Object.entries(state.revokedSessions ?? {})) if (exp > now) revoked[id] = exp;
	revoked[sid] = expiresMs;
	return {
		...state,
		revokedSessions: revoked
	};
}
/** Whether `sid` names a session that has been signed out. */
function isSessionRevoked(state, sid) {
	if (sid === void 0) return false;
	return Object.hasOwn(state.revokedSessions ?? {}, sid);
}
function defaultState() {
	return {
		cookieSecret: randomBytes(32).toString("base64"),
		sessionEpoch: 0
	};
}
function parseRevokedSessions(raw) {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return void 0;
	const now = Date.now();
	const out = {};
	let anyLive = false;
	for (const [sid, exp] of Object.entries(raw)) if (typeof exp === "number" && Number.isFinite(exp) && exp > now) {
		out[sid] = exp;
		anyLive = true;
	}
	return anyLive ? out : void 0;
}
/** Load state; on first run (or a corrupt file) generate a fresh secret. */
function loadState(home = homedir()) {
	const dir = stateDir(home);
	try {
		const raw = readFileSync(join(dir, STATE_FILENAME), "utf8");
		const parsed = JSON.parse(raw);
		if (typeof parsed?.cookieSecret === "string" && parsed.cookieSecret.length >= 16) {
			const sessionEpoch = typeof parsed.sessionEpoch === "number" && Number.isSafeInteger(parsed.sessionEpoch) ? parsed.sessionEpoch : 0;
			const base = {
				cookieSecret: parsed.cookieSecret,
				sessionEpoch
			};
			if (parsed.password !== void 0) base.password = parsed.password;
			const revoked = parseRevokedSessions(parsed.revokedSessions);
			if (revoked !== void 0) base.revokedSessions = revoked;
			return base;
		}
		return defaultState();
	} catch {
		return defaultState();
	}
}
/** Persist state atomically. */
function saveState(state, home = homedir()) {
	const dir = stateDir(home);
	mkdirSync(dir, { recursive: true });
	const target = join(dir, STATE_FILENAME);
	const tmp = join(dir, `.state.${process.pid}.tmp`);
	writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 384 });
	renameSync(tmp, target);
	try {
		chmodSync(target, 384);
	} catch {}
}
//#endregion
//#region src/login.ts
/**
* Plugin version, read from package.json at module load. Used for the login
* page badge so it always reflects the installed version (no hardcoding).
* Resolves one level up from this file (src/ or lib/ → package root).
*/
const PLUGIN_VERSION$1 = (() => {
	try {
		const here = dirname(fileURLToPath(import.meta.url));
		const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
		return typeof pkg.version === "string" ? pkg.version : "0.0.0";
	} catch {
		return "0.0.0";
	}
})();
/** Security headers for the login page (a security gate). */
const LOGIN_SECURITY_HEADERS = {
	"x-frame-options": "DENY",
	"x-content-type-options": "nosniff",
	"content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'none'; img-src data:",
	"referrer-policy": "no-referrer"
};
/** The bridge's login path. */
const LOGIN_PATH = "/__bridge_login";
/** Escape a string for safe inclusion in an HTML attribute. */
function escapeHtml(value) {
	return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
/**
* Render the login page.
*/
function renderLoginPage(error) {
	const errHtml = error ? `<div class="alert" role="alert">${escapeHtml(error)}</div>` : "";
	return `<!DOCTYPE html>
<html lang="zh">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>DSH Bridge</title>
<style>
:root {
  --color-bg-canvas: #f0f2f5;
  --color-bg-surface: #ffffff;
  --color-bg-subtle: #f5f7fa;
  --color-text-primary: #1a1a2e;
  --color-text-secondary: #5a6072;
  --color-text-tertiary: #9ca3b0;
  --color-border-subtle: rgba(226, 232, 240, 0.6);
  --color-border-default: #dfe3ea;
  --color-border-focus: #3b82f6;
  --color-brand-primary: #2563eb;
  --color-brand-hover: #1d4ed8;
  --color-brand-active: #1e40af;
  --color-brand-soft: rgba(37, 99, 235, 0.08);
  --color-status-danger: #dc2626;
  --color-status-danger-bg: #fef2f2;
  --shadow-card: 0 2px 8px rgba(16, 24, 40, 0.04), 0 8px 24px rgba(16, 24, 40, 0.06);
  --radius-card: 16px;
  --radius-input: 8px;
  --radius-btn: 8px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --color-bg-canvas: #0d1117;
    --color-bg-surface: #161b22;
    --color-bg-subtle: #1c2128;
    --color-text-primary: #e6edf3;
    --color-text-secondary: #8b949e;
    --color-text-tertiary: #6e7681;
    --color-border-subtle: rgba(48, 54, 61, 0.6);
    --color-border-default: #30363d;
    --color-border-focus: #58a6ff;
    --color-brand-primary: #3b82f6;
    --color-brand-hover: #2563eb;
    --color-brand-active: #1d4ed8;
    --color-brand-soft: rgba(59, 130, 246, 0.12);
    --color-status-danger: #f87171;
    --color-status-danger-bg: rgba(220, 38, 38, 0.15);
    --shadow-card: 0 2px 8px rgba(0, 0, 0, 0.3), 0 8px 24px rgba(0, 0, 0, 0.4);
  }
}
* { box-sizing: border-box; }
html { height: 100%; }
body {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  min-height: 100dvh;
  margin: 0;
  padding: 16px;
  background: var(--color-bg-canvas);
  background-image: radial-gradient(ellipse 80% 60% at 50% 0%, var(--color-brand-soft) 0%, transparent 70%);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
  color: var(--color-text-primary);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
.card {
  background: var(--color-bg-surface);
  padding: 40px 36px 32px;
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  width: min(380px, 100%);
  border: 0.5px solid var(--color-border-subtle);
  animation: card-in 0.35s cubic-bezier(0.21, 1.02, 0.73, 1) both;
}
@keyframes card-in {
  from { opacity: 0; transform: translateY(12px) scale(0.98); }
  to   { opacity: 1; transform: translateY(0) scale(1); }
}
@media (max-width: 420px) {
  body { padding: 12px; }
  .card { padding: 28px 24px 24px; }
}
.brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  margin-bottom: 28px;
}
.brand-icon {
  width: 44px;
  height: 44px;
  background: linear-gradient(135deg, var(--color-brand-primary) 0%, var(--color-brand-hover) 100%);
  border-radius: 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 2px 8px rgba(37, 99, 235, 0.25);
}
.brand-icon svg {
  width: 22px;
  height: 22px;
  color: #fff;
}
h1 {
  font-size: 22px;
  line-height: 30px;
  font-weight: 700;
  color: var(--color-text-primary);
  margin: 0;
  text-align: center;
  letter-spacing: -0.01em;
}
.subtitle {
  font-size: 14px;
  line-height: 22px;
  color: var(--color-text-secondary);
  margin: 6px 0 0;
  text-align: center;
}
.alert {
  background: var(--color-status-danger-bg);
  color: var(--color-status-danger);
  font-size: 13px;
  line-height: 20px;
  padding: 10px 14px;
  border-radius: var(--radius-input);
  margin-bottom: 20px;
  border: 0.5px solid rgba(220, 38, 38, 0.15);
}
form { margin: 0; }
.field {
  margin-bottom: 20px;
}
label {
  display: block;
  font-size: 14px;
  line-height: 20px;
  font-weight: 500;
  color: var(--color-text-primary);
  margin-bottom: 8px;
}
input[type="password"] {
  width: 100%;
  height: 44px;
  padding: 0 14px;
  border: 1px solid var(--color-border-default);
  border-radius: var(--radius-input);
  background: var(--color-bg-surface);
  color: var(--color-text-primary);
  font-size: 15px;
  line-height: 22px;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}
input[type="password"]::placeholder {
  color: var(--color-text-tertiary);
}
input[type="password"]:focus {
  outline: none;
  border-color: var(--color-border-focus);
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.1);
}
.btn-primary {
  width: 100%;
  height: 44px;
  padding: 0 16px;
  background: var(--color-brand-primary);
  color: #fff;
  border: none;
  border-radius: var(--radius-btn);
  font-size: 15px;
  line-height: 22px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.1s ease;
  letter-spacing: 0.01em;
}
.btn-primary:hover {
  background: var(--color-brand-hover);
}
.btn-primary:active {
  background: var(--color-brand-active);
  transform: scale(0.985);
}
.btn-primary:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.3);
}
.footer {
  margin-top: 28px;
  text-align: center;
  font-size: 12px;
  line-height: 18px;
  color: var(--color-text-tertiary);
}
.version-badge {
  display: inline-block;
  font-size: 10px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 10px;
  background: var(--color-brand-soft);
  color: var(--color-brand-primary);
  font-family: ui-monospace, "SF Mono", "Cascadia Code", monospace;
  letter-spacing: 0.04em;
  vertical-align: middle;
  margin-left: 6px;
}
</style>
</head>
<body>
<div class="card">
  <div class="brand">
    <div class="brand-icon">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"><path d="M32 10 L51 21 L51 43 L32 54 L13 43 L13 21 Z"/><path d="M32 22 L22 40 M32 22 L42 40 M22 40 L42 40"/><circle cx="32" cy="22" r="4" fill="currentColor" stroke="none"/><circle cx="22" cy="40" r="4" fill="currentColor" stroke="none"/><circle cx="42" cy="40" r="4" fill="currentColor" stroke="none"/></svg>
    </div>
    <div>
      <h1>DSH Bridge <span class="version-badge">v${PLUGIN_VERSION$1}</span></h1>
      <p class="subtitle">代理桥接服务 · 输入密码后访问</p>
    </div>
  </div>
  ${errHtml}
  <form method="POST" action="${LOGIN_PATH}">
    <div class="field">
      <label for="password">访问密码</label>
      <input type="password" id="password" name="password" placeholder="••••••••" autofocus required>
    </div>
    <button type="submit" class="btn-primary">登 录</button>
  </form>
  <div class="footer">DeepSeek Harness Proxy Bridge</div>
</div>
</body>
</html>`;
}
/** Serve the GET login page. */
function serveLoginGet(res, extraHeaders = {}) {
	res.writeHead(200, {
		"content-type": "text/html; charset=utf-8",
		"cache-control": "no-store",
		...LOGIN_SECURITY_HEADERS,
		...extraHeaders
	});
	res.end(renderLoginPage());
}
/** Serve a login error page. */
function serveLoginError(res, error, extraHeaders = {}) {
	res.writeHead(200, {
		"content-type": "text/html; charset=utf-8",
		"cache-control": "no-store",
		...LOGIN_SECURITY_HEADERS,
		...extraHeaders
	});
	res.end(renderLoginPage(error));
}
/** Serve the rate-limit response. */
function serveRateLimited(res, extraHeaders = {}) {
	res.writeHead(429, {
		"content-type": "text/plain; charset=utf-8",
		"cache-control": "no-store",
		...LOGIN_SECURITY_HEADERS,
		...extraHeaders
	});
	res.end("Too many login attempts. Please try again later.");
}
/** Read a request body up to a byte ceiling, rejecting anything larger. */
function readBody(req, maxBytes, res) {
	return new Promise((resolve) => {
		let size = 0;
		const chunks = [];
		req.on("data", (chunk) => {
			size += chunk.length;
			if (size > maxBytes) {
				res.writeHead(413);
				res.end();
				resolve(void 0);
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			resolve(Buffer.concat(chunks).toString("utf8"));
		});
		req.on("error", () => {
			res.writeHead(400);
			res.end();
			resolve(void 0);
		});
	});
}
//#endregion
//#region src/proxy.ts
/**
* The reverse-proxy bridge: a `node:http(s)` server that forwards every request
* to the loopback DSH web server. Designed to sit behind a TLS-terminating
* reverse proxy (nginx), so it skips the strict same-site Origin/Host fence
* that breaks WebSocket upgrades through nginx → gateway → DSH chains.
*
* Security model:
* - Trusts the upstream terminator (nginx) for security. The bridge itself
*   does NOT enforce same-site checks — nginx (or the CDN in front of it)
*   is responsible for access control.
* - Optional password gate: when a password is set, every request must carry
*   a valid session cookie. This is a second layer on top of nginx's auth.
* - The bridge rewrites Host/Origin to the loopback DSH port so the upstream
*   sees requests as if they came from localhost.
* - Sessions are revocable: each carries a random id, so signing out retires
*   exactly that session; a password change bumps the epoch and kills all.
* - Rate limiting protects the login path from brute-force attacks.
* - Optional TLS: self-signed certificate for direct HTTPS access.
*
* @module @painclown/dsh-proxy-bridge/proxy
*/
/** Hop-by-hop headers a proxy must not forward (RFC 9110 §7.6.1). */
const HOP_BY_HOP = /* @__PURE__ */ new Set([
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"proxy-connection",
	"te",
	"trailer",
	"transfer-encoding"
]);
/** Headers that control the connection itself; kept only for WS upgrades. */
const UPGRADE_HEADERS = /* @__PURE__ */ new Set(["connection", "upgrade"]);
/** Forwarding headers from the upstream proxy — drop them, we re-derive. */
const FORWARDING_HEADERS = /* @__PURE__ */ new Set([
	"forwarded",
	"x-forwarded-for",
	"x-forwarded-host",
	"x-forwarded-port",
	"x-forwarded-proto",
	"x-real-ip"
]);
/**
* Build the outbound headers for one relayed request: rewrite Host/Origin to
* the loopback DSH port, drop hop-by-hop and caller-supplied forwarding headers.
* When `keepUpgrade` is true (WS upgrade), connection/upgrade headers are preserved.
*/
function buildUpstreamHeaders(headers, dshPort, keepUpgrade) {
	const out = { ...headers };
	out.host = `127.0.0.1:${dshPort}`;
	if (typeof out.origin === "string") out.origin = `http://127.0.0.1:${dshPort}`;
	for (const name of HOP_BY_HOP) delete out[name];
	for (const name of UPGRADE_HEADERS) if (!keepUpgrade) delete out[name];
	for (const name of FORWARDING_HEADERS) delete out[name];
	return out;
}
function base64url(buf) {
	return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function base64urlDecode(str) {
	let s = str.replace(/-/g, "+").replace(/_/g, "/");
	while (s.length % 4) s += "=";
	return Buffer.from(s, "base64");
}
/** DSH cookie name: `dsh-auth-` + base64url(sha256(authority)). */
const dshCookieNameCache = /* @__PURE__ */ new Map();
function dshCookieName(authority) {
	let name = dshCookieNameCache.get(authority);
	if (name === void 0) {
		name = "dsh-auth-" + base64url(crypto.createHash("sha256").update(authority).digest());
		dshCookieNameCache.set(authority, name);
	}
	return name;
}
/** Encode a DSH browser-session cookie: `v1.<base64url(JSON)>.<base64url(HMAC)>`. */
function dshEncodeCookie(payload, secretB64) {
	const secret = base64urlDecode(secretB64);
	const body = base64url(Buffer.from(JSON.stringify(payload), "utf8"));
	return `v1.${body}.${base64url(crypto.createHmac("sha256", secret).update(body).digest())}`;
}
/** Generate a DSH auth cookie for the given authority and secret. */
const dshCookieCache = /* @__PURE__ */ new Map();
function generateDshCookie(dshPort, secretB64) {
	const key = `${dshPort}:${secretB64}`;
	const hit = dshCookieCache.get(key);
	if (hit && Date.now() - hit.t < 864e5) return hit.v;
	const v = mintDshCookie(dshPort, secretB64);
	dshCookieCache.set(key, {
		t: Date.now(),
		v
	});
	return v;
}
function mintDshCookie(dshPort, secretB64) {
	const authority = `127.0.0.1:${dshPort}`;
	const now = Date.now();
	const value = dshEncodeCookie({
		version: 1,
		authority,
		issuedAt: now,
		expiresAt: now + 2592e6
	}, secretB64);
	return `${dshCookieName(authority)}=${value}`;
}
/** Apply configured path rewrites to the upstream path. */
function rewritePath(path, rewrites) {
	if (!rewrites || rewrites.length === 0) return path;
	for (const [from, to] of rewrites) if (path.startsWith(from)) return to + path.slice(from.length);
	return path;
}
/** Check if a request already carries a DSH auth cookie (exact name match). */
function hasDshCookie(req, dshPort) {
	const cookieHeader = req.headers.cookie;
	if (!cookieHeader) return false;
	const expectedName = dshCookieName(`127.0.0.1:${dshPort}`);
	return cookieHeader.split(";").some((segment) => {
		const at = segment.indexOf("=");
		return at !== -1 && segment.slice(0, at).trim() === expectedName;
	});
}
/** Build the Set-Cookie header for a bridge session. */
function sessionCookie(name, value, maxAgeDays, secure) {
	const attrs = `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeDays * 86400}`;
	return secure ? `${attrs}; Secure` : attrs;
}
/** Extract a cookie value by name from a Cookie header. */
function cookieValue(headerValue, name) {
	for (const segment of headerValue.split(";")) {
		const at = segment.indexOf("=");
		if (at === -1 || segment.slice(0, at).trim() !== name) continue;
		return segment.slice(at + 1).trim();
	}
}
/**
* Simple circuit breaker for upstream DSH connections. After `threshold`
* consecutive failures the breaker opens for `cooldownMs`, short-circuiting
* requests with 503 instead of attempting new TCP connections.
*/
var CircuitBreaker = class {
	threshold;
	cooldownMs;
	failures = 0;
	state = "closed";
	openedAt = 0;
	/** True while a half-open probe request is in flight. */
	probing = false;
	probedAt = 0;
	constructor(threshold, cooldownMs) {
		this.threshold = threshold;
		this.cooldownMs = cooldownMs;
	}
	/** Returns true if the request should be allowed through. */
	allow() {
		const now = Date.now();
		if (this.state === "closed") return true;
		if (this.state === "open") {
			if (now - this.openedAt >= this.cooldownMs) {
				this.state = "half-open";
				this.probing = true;
				this.probedAt = now;
				return true;
			}
			return false;
		}
		if (!this.probing || now - this.probedAt >= this.cooldownMs) {
			this.probing = true;
			this.probedAt = now;
			return true;
		}
		return false;
	}
	recordSuccess() {
		this.failures = 0;
		this.probing = false;
		this.state = "closed";
	}
	recordFailure() {
		this.probing = false;
		this.failures++;
		if (this.state === "half-open" || this.failures >= this.threshold) {
			this.state = "open";
			this.openedAt = Date.now();
		}
	}
	get isOpen() {
		return this.state === "open";
	}
};
/**
* The bridge proxy server. Forwards HTTP requests and relays WebSocket
* upgrades to the loopback DSH server. No same-site fence — the upstream
* terminator (nginx) is trusted for access control.
*/
var ProxyBridge = class {
	server = null;
	config;
	running = false;
	rateLimiter = new RateLimiter(5, 6e4);
	/** Keep-alive connection pool for upstream DSH requests. */
	agent = new http.Agent({
		keepAlive: true,
		maxSockets: 50,
		maxTotalSockets: 100
	});
	/** Circuit breaker: 5 consecutive failures → 30 s open. */
	breaker = new CircuitBreaker(5, 3e4);
	/** Active WebSocket sockets, destroyed on graceful shutdown. */
	activeSockets = /* @__PURE__ */ new Set();
	/** In-flight HTTP request count for graceful shutdown. */
	inFlight = 0;
	/** Basic metrics. */
	metrics = {
		requests: 0,
		totalLatencyMs: 0,
		wsConnections: 0
	};
	constructor(config) {
		this.config = config;
	}
	/** Start listening. Resolves when the server is bound. */
	async listen() {
		if (this.running) return;
		this.running = true;
		const { port, dshPort, secureCookies, tls } = this.config;
		const server = tls ? https.createServer({
			cert: tls.cert,
			key: tls.key
		}, (req, res) => this.handleHttp(req, res)) : http.createServer((req, res) => this.handleHttp(req, res));
		server.on("upgrade", (req, socket, head) => {
			this.handleUpgrade(req, socket, head);
		});
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, "0.0.0.0", () => {
				server.removeListener("error", reject);
				resolve();
			});
		});
		this.server = server;
	}
	/**
	* Graceful shutdown: stop accepting new connections, destroy active WS
	* sockets, wait for in-flight HTTP requests to drain (up to 5 s), then
	* tear down the connection pool.
	*/
	async close() {
		if (!this.server) return;
		this.running = false;
		for (const socket of this.activeSockets) socket.destroy();
		this.activeSockets.clear();
		await new Promise((resolve) => {
			const deadline = Date.now() + 5e3;
			const timer = setInterval(() => {
				if (this.inFlight === 0 || Date.now() >= deadline) {
					clearInterval(timer);
					resolve();
				}
			}, 50);
			this.server.close(() => {
				clearInterval(timer);
				resolve();
			});
		});
		this.server = null;
		this.agent.destroy();
	}
	/** Whether the server is currently listening. */
	get isRunning() {
		return this.running;
	}
	/** The bound port (useful when port 0 was requested). */
	get address() {
		const addr = this.server?.address();
		return addr && typeof addr === "object" ? addr : null;
	}
	sourceOf(req) {
		const classifier = this.config.classifySource;
		if (classifier !== void 0) return classifier(req);
		return classifySource(req.socket.remoteAddress, this.config.lanCidrs);
	}
	hasValidAuth(req) {
		const { state, cookieName, secureCookies } = this.config;
		const cookieHeader = req.headers.cookie;
		if (!cookieHeader) return false;
		const value = cookieValue(cookieHeader, cookieName);
		if (value === void 0) return false;
		const claims = verifySession(state.cookieSecret, value, Date.now(), state.sessionEpoch);
		if (claims === void 0) return false;
		if (isSessionRevoked(state, claims.sid)) return false;
		return true;
	}
	requiresLogin(req) {
		if (this.config.password === void 0) return false;
		const source = this.sourceOf(req);
		if (source === "loopback" || source === "lan") {
			if (this.config.lanPasswordless) return false;
		}
		return true;
	}
	handleHttp(req, res) {
		try {
			const path = new URL(req.url ?? "/", "http://bridge.invalid").pathname;
			if (this.config.tls !== void 0) res.setHeader("strict-transport-security", "max-age=31536000; includeSubDomains");
			if (path === "/__bridge/health" && req.method === "GET") {
				const avgLatency = this.metrics.requests > 0 ? Math.round(this.metrics.totalLatencyMs / this.metrics.requests) : 0;
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({
					ok: true,
					uptime: Math.round(process.uptime()),
					port: this.address?.port ?? this.config.port,
					inFlight: this.inFlight,
					wsConnections: this.activeSockets.size,
					metrics: {
						requests: this.metrics.requests,
						avgLatencyMs: avgLatency,
						wsConnectionsTotal: this.metrics.wsConnections
					},
					circuitBreaker: this.breaker.isOpen ? "open" : "closed"
				}));
				return;
			}
			if (path === "/__bridge_login" && req.method === "GET") {
				serveLoginGet(res);
				return;
			}
			if (path === "/__bridge_login" && req.method === "POST") {
				this.handleLogin(req, res);
				return;
			}
			if (path === "/__bridge_logout" && req.method === "POST") {
				this.handleLogout(req, res);
				return;
			}
			if (this.requiresLogin(req) && !this.hasValidAuth(req)) {
				serveLoginGet(res);
				return;
			}
			this.forwardToDsh(req, res);
		} catch (err) {
			if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
			res.end(`Internal error: ${err.message}`);
		}
	}
	async handleLogin(req, res) {
		this.sourceOf(req);
		const key = req.socket.remoteAddress ?? "unknown";
		if (!this.rateLimiter.allow(key)) {
			serveRateLimited(res);
			return;
		}
		const body = await readBody(req, 4096, res);
		if (body === void 0) return;
		const submitted = new URLSearchParams(body).get("password") ?? "";
		const { state, cookieName, cookieMaxAgeDays, secureCookies } = this.config;
		if (this.config.password !== void 0 && await verifyPassword(state, submitted)) {
			const sid = randomBytes(16).toString("base64url");
			const maxAgeMs = cookieMaxAgeDays * 86400 * 1e3;
			const value = signCookie(state.cookieSecret, Date.now() + maxAgeMs, state.sessionEpoch, sid);
			res.writeHead(302, {
				location: "/",
				"set-cookie": sessionCookie(cookieName, value, cookieMaxAgeDays, secureCookies)
			});
			res.end();
		} else serveLoginError(res, "密码错误");
	}
	handleLogout(req, res) {
		const { state, cookieName, secureCookies } = this.config;
		const cookieHeader = req.headers.cookie;
		if (cookieHeader) {
			const value = cookieValue(cookieHeader, cookieName);
			if (value !== void 0) {
				const claims = verifySession(state.cookieSecret, value, Date.now(), state.sessionEpoch);
				if (claims?.sid !== void 0) {
					const newState = revokeSession(state, claims.sid, claims.exp);
					this.config.onStateChange?.(newState);
				}
			}
		}
		res.writeHead(302, {
			location: LOGIN_PATH,
			"set-cookie": `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookies ? "; Secure" : ""}`
		});
		res.end();
	}
	forwardToDsh(req, res) {
		const { dshPort, dshSecret } = this.config;
		this.inFlight++;
		const startTime = Date.now();
		let settled = false;
		const done = () => {
			if (settled) return;
			settled = true;
			this.inFlight--;
			this.metrics.requests++;
			this.metrics.totalLatencyMs += Date.now() - startTime;
		};
		res.on("close", done);
		res.on("error", done);
		if (!this.breaker.allow()) {
			if (!res.headersSent) res.writeHead(503, {
				"content-type": "text/plain",
				"retry-after": "30"
			});
			res.end("Service Unavailable: upstream DSH is down (circuit open)");
			return;
		}
		const headers = buildUpstreamHeaders(req.headers, dshPort, false);
		if (dshSecret && !hasDshCookie(req, dshPort)) {
			const dshCookie = generateDshCookie(dshPort, dshSecret);
			headers.cookie = headers.cookie ? `${headers.cookie}; ${dshCookie}` : dshCookie;
		}
		const upstreamPath = rewritePath(req.url ?? "/", this.config.pathRewrites);
		const upstreamReq = http.request({
			hostname: "127.0.0.1",
			port: dshPort,
			path: upstreamPath,
			method: req.method,
			headers,
			agent: this.agent
		}, (upstreamRes) => {
			const status = upstreamRes.statusCode ?? 502;
			if (status < 500) this.breaker.recordSuccess();
			else this.breaker.recordFailure();
			if (status >= 400) this.config.log?.("warn", `${req.method} ${upstreamPath} → ${status}`);
			const resHeaders = { ...upstreamRes.headers };
			delete resHeaders["transfer-encoding"];
			res.writeHead(status, resHeaders);
			upstreamRes.pipe(res);
			res.on("close", () => {
				if (!upstreamRes.complete) upstreamRes.destroy();
			});
		});
		res.on("close", () => {
			if (!res.writableFinished) upstreamReq.destroy();
		});
		upstreamReq.on("error", (err) => {
			this.breaker.recordFailure();
			if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
			res.end(`Bad Gateway: ${err.message}`);
			req.destroy();
		});
		req.on("error", () => {
			upstreamReq.destroy();
		});
		req.pipe(upstreamReq);
	}
	handleUpgrade(req, socket, head) {
		try {
			if (this.requiresLogin(req) && !this.hasValidAuth(req)) {
				socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
				socket.end();
				return;
			}
			const { dshPort, dshSecret, wsPaths, pathRewrites } = this.config;
			const upstreamPath = rewritePath(req.url ?? "/", pathRewrites);
			if (wsPaths.length > 0) {
				const pathname = new URL(upstreamPath, "http://bridge.invalid").pathname;
				if (!wsPaths.includes(pathname)) {
					socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
					socket.end();
					return;
				}
			}
			const headers = buildUpstreamHeaders(req.headers, dshPort, true);
			if (dshSecret && !hasDshCookie(req, dshPort)) {
				const dshCookie = generateDshCookie(dshPort, dshSecret);
				headers.cookie = headers.cookie ? `${headers.cookie}; ${dshCookie}` : dshCookie;
			}
			const rawHeaders = Object.entries(headers).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join("\r\n");
			const requestLine = `${req.method ?? "GET"} ${upstreamPath} HTTP/1.1\r\n${rawHeaders}\r\n\r\n`;
			const upstream = net.connect({
				host: "127.0.0.1",
				port: dshPort
			});
			let handshakeSettled = false;
			const handshakeTimer = setTimeout(() => {
				if (handshakeSettled) return;
				handshakeSettled = true;
				upstream.destroy();
				if (!socket.destroyed) {
					socket.write("HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n");
					socket.end();
				}
			}, 15e3);
			socket.on("close", () => upstream.destroy());
			upstream.on("connect", () => {
				upstream.write(requestLine);
				if (head.length > 0) upstream.write(head);
			});
			let buf = Buffer.alloc(0);
			const onData = (chunk) => {
				buf = Buffer.concat([buf, chunk]);
				const headerEnd = buf.indexOf("\r\n\r\n");
				if (headerEnd === -1) return;
				const statusLine = buf.slice(0, headerEnd).toString().split("\r\n")[0];
				const statusCode = parseInt(statusLine.split(" ")[1] ?? "0", 10);
				upstream.removeListener("data", onData);
				handshakeSettled = true;
				clearTimeout(handshakeTimer);
				if (statusCode === 101) {
					socket.write(buf);
					upstream.pipe(socket);
					socket.pipe(upstream);
					upstream.on("error", () => socket.destroy());
					socket.on("error", () => upstream.destroy());
					upstream.on("close", () => socket.destroy());
					socket.on("close", () => upstream.destroy());
				} else {
					socket.write(buf);
					upstream.pipe(socket);
					upstream.on("end", () => socket.end());
					upstream.on("error", () => socket.destroy());
					socket.on("error", () => upstream.destroy());
				}
			};
			upstream.on("data", onData);
			const wsSocket = socket;
			this.activeSockets.add(wsSocket);
			this.metrics.wsConnections++;
			const cleanup = () => this.activeSockets.delete(wsSocket);
			wsSocket.on("close", cleanup);
			upstream.on("close", cleanup);
			upstream.on("error", (err) => {
				if (handshakeSettled) return;
				handshakeSettled = true;
				clearTimeout(handshakeTimer);
				if (!socket.destroyed) {
					socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
					socket.end(`Bridge upstream error: ${err.message}\r\n`);
				}
			});
			socket.on("error", () => {
				upstream.destroy();
			});
		} catch (err) {
			if (!socket.destroyed) {
				socket.write("HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n");
				socket.end();
			}
		}
	}
};
//#endregion
//#region src/tls.ts
/**
* Self-signed TLS certificate management for the proxy bridge.
*
* @module @painclown/dsh-proxy-bridge/tls
*/
const SELF_SIGNED_CERT_FILE = "selfsigned.crt";
const SELF_SIGNED_KEY_FILE = "selfsigned.key";
function privateWrite(path, content) {
	writeFileSync(path, content, { mode: 384 });
	try {
		chmodSync(path, 384);
	} catch {}
}
/**
* Load the persisted self-signed certificate, generating it on first use.
*/
function loadOrCreateSelfSigned(opts, home = homedir()) {
	const dir = stateDir(home);
	const certPath = join(dir, SELF_SIGNED_CERT_FILE);
	const keyPath = join(dir, SELF_SIGNED_KEY_FILE);
	if (existsSync(certPath) && existsSync(keyPath)) try {
		const cert = readFileSync(certPath, "utf8");
		const key = readFileSync(keyPath, "utf8");
		if (cert.length > 0 && key.length > 0) return {
			material: {
				cert,
				key
			},
			created: false
		};
	} catch {}
	mkdirSync(dir, { recursive: true });
	const cn = opts.commonName ?? opts.hosts[0] ?? "localhost";
	const alt = opts.hosts.length > 0 ? `subjectAltName=${opts.hosts.map((h) => `DNS:${h}`).join(",")}` : "";
	const args = [
		"req",
		"-x509",
		"-newkey",
		"rsa:2048",
		"-keyout",
		keyPath,
		"-out",
		certPath,
		"-days",
		String(opts.days),
		"-nodes",
		"-subj",
		`/CN=${cn}`
	];
	if (alt) args.push("-extensions", "v3_ext", "-config", `(dn) [dn]\n[req]\ndistinguished_name=dn\n[ v3_ext ]\n${alt}`);
	try {
		execFileSync("openssl", args, { stdio: "pipe" });
	} catch (err) {
		throw new Error(`Failed to generate self-signed certificate: ${err.message}`);
	}
	const cert = readFileSync(certPath, "utf8");
	const key = readFileSync(keyPath, "utf8");
	privateWrite(keyPath, key);
	privateWrite(certPath, cert);
	return {
		material: {
			cert,
			key
		},
		created: true
	};
}
//#endregion
//#region src/index.ts
/**
* Plugin version, read from package.json at module load. Used for the config
* card badge so it always reflects the installed version (no hardcoding).
* Resolves one level up from this file (src/ or lib/ → package root).
*/
const PLUGIN_VERSION = (() => {
	try {
		const here = dirname(fileURLToPath(import.meta.url));
		const pkg = JSON.parse(readFileSync(join(here, "..", "package.json"), "utf8"));
		return typeof pkg.version === "string" ? pkg.version : "0.0.0";
	} catch {
		return "0.0.0";
	}
})();
/** Plugin identifier for the DSH bundle. */
const name = "dsh-proxy-bridge";
/**
* Services this plugin requires from the DSH runtime. Note: `logger` is NOT
* listed here — it's assigned directly on the base context (`ctx.logger`),
* so property lookup resolves it immediately without going through the
* inject-gated service path. Only genuinely injected services (like `tools`)
* need to be declared.
*/
const inject = ["tools"];
proxyBridgePlugin.inject = inject;
/**
* cordis only validates/passes through the loader's YAML `config:` block as
* the plugin's second constructor argument when the plugin exposes a
* `Config` schema (checked via plugin.Config["~standard"].validate). Without
* this, cordis.patch.yml's `config: { enabled: true, port: 3083, ... }` is
* silently discarded and the plugin always boots with hardcoded defaults.
*/
const Config = BridgeConfig;
proxyBridgePlugin.Config = Config;
/**
* Create the bridge controller that manages the proxy lifecycle.
*
* Config precedence (lowest to highest): hardcoded defaults, the
* loader-supplied `initialConfig` (the YAML `config:` block in
* cordis.patch.yml / bundle insert), then anything already persisted in
* SettingsService (so `proxy_bridge config` calls survive a reload without
* being clobbered by the YAML every restart).
*/
function createController(ctx, initialConfig) {
	let bridge = null;
	let config = {
		enabled: false,
		port: DEFAULT_PORT,
		dshPort: DEFAULT_DSH_PORT,
		password: "",
		cookieName: DEFAULT_COOKIE_NAME,
		cookieMaxAgeDays: 30,
		dshSecret: "",
		secureCookies: false,
		tlsEnabled: false,
		tlsDays: 365,
		tlsHosts: [],
		lanCidrs: [],
		lanPasswordless: false,
		wsPaths: ["/api/remote.mux"],
		pathRewrites: [["/sidebar/api/", "/api/"]],
		...initialConfig
	};
	let state = loadState();
	try {
		const settings = ctx.settings;
		if (settings) {
			const stored = settings.describe().find((d) => d.ns === SETTINGS_NAMESPACE)?.value;
			if (stored) config = {
				...config,
				...stored
			};
		}
	} catch {}
	async function syncStatePassword() {
		const password = config.password || void 0;
		state = await setPassword(state, password);
		saveState(state);
	}
	async function start() {
		if (bridge?.isRunning) return;
		await syncStatePassword();
		let tls;
		if (config.tlsEnabled) {
			const hosts = config.tlsHosts.length > 0 ? config.tlsHosts : ["localhost", "127.0.0.1"];
			const { material, created } = loadOrCreateSelfSigned({
				hosts,
				days: config.tlsDays,
				commonName: hosts[0]
			});
			tls = material;
			if (created) ctx.logger.info(`[proxy-bridge] generated self-signed TLS certificate (CN=${hosts[0]})`);
		}
		bridge = new ProxyBridge({
			port: config.port,
			dshPort: config.dshPort,
			password: config.password || void 0,
			cookieName: config.cookieName,
			cookieMaxAgeDays: config.cookieMaxAgeDays,
			dshSecret: config.dshSecret || void 0,
			secureCookies: config.secureCookies || config.tlsEnabled,
			tls,
			lanCidrs: config.lanCidrs,
			lanPasswordless: config.lanPasswordless,
			wsPaths: config.wsPaths,
			pathRewrites: config.pathRewrites.map((pair) => [pair[0] ?? "", pair[1] ?? ""]),
			log: (level, message) => ctx.logger[level === "error" ? "error" : level === "warn" ? "warn" : "info"](`[proxy-bridge] ${message}`),
			state,
			onStateChange: (newState) => {
				state = newState;
				saveState(state);
			}
		});
		await bridge.listen();
		const proto = config.tlsEnabled ? "https" : "http";
		ctx.logger.info(`[proxy-bridge] listening on 0.0.0.0:${config.port} → 127.0.0.1:${config.dshPort} (${proto})`);
	}
	async function stop() {
		if (bridge) {
			await bridge.close();
			bridge = null;
			ctx.logger.info("[proxy-bridge] stopped");
		}
	}
	async function restart() {
		await stop();
		if (config.enabled && true) await start();
	}
	async function updateConfig(partial) {
		const oldPort = config.port;
		const oldDshPort = config.dshPort;
		const oldEnabled = config.enabled;
		const oldPassword = config.password;
		const oldTlsEnabled = config.tlsEnabled;
		const oldTlsDays = config.tlsDays;
		const oldTlsHosts = config.tlsHosts;
		config = {
			...config,
			...partial
		};
		try {
			await ctx.settings.update(SETTINGS_NAMESPACE, config);
		} catch {}
		if (config.password !== oldPassword) await syncStatePassword();
		if (config.port !== oldPort || config.dshPort !== oldDshPort || config.enabled !== oldEnabled || config.tlsEnabled !== oldTlsEnabled || config.tlsDays !== oldTlsDays || JSON.stringify(config.tlsHosts) !== JSON.stringify(oldTlsHosts)) await restart();
	}
	function status() {
		return {
			running: bridge?.isRunning ?? false,
			port: config.port,
			dshPort: config.dshPort,
			hasPassword: config.password.length > 0,
			tls: config.tlsEnabled
		};
	}
	return {
		bridge,
		get config() {
			return config;
		},
		get state() {
			return state;
		},
		start,
		stop,
		restart,
		updateConfig,
		status
	};
}
/**
* Host service backing the generated `ctx.remote.bridge` namespace. The web
* configuration card (src/client) reads and writes the bridge through this
* service over the Typert WebSocket RPC — there is no raw HTTP endpoint.
*
* The constructor self-registers with the Typert Gateway (inherited from
* `TypertRemoteService`), so instantiating it in the plugin body is enough
* for the client to reach `ctx.remote.bridge.*`.
*/
var BridgeRemoteService = class extends TypertRemoteService {
	controller;
	constructor(ctx, controller) {
		super(ctx, "bridgeController", { namespace: "bridge" });
		this.controller = controller;
	}
	/** Current bridge status (running state, ports, protocol, auth mode). */
	status() {
		return this.controller.status();
	}
	/** Redacted config view for the configuration card form. */
	getConfig() {
		const c = this.controller.config;
		return {
			version: PLUGIN_VERSION,
			enabled: c.enabled,
			port: c.port,
			dshPort: c.dshPort,
			hasPassword: c.password.length > 0,
			cookieName: c.cookieName,
			cookieMaxAgeDays: c.cookieMaxAgeDays,
			hasDshSecret: c.dshSecret.length > 0,
			secureCookies: c.secureCookies,
			tlsEnabled: c.tlsEnabled,
			tlsDays: c.tlsDays,
			tlsHosts: c.tlsHosts,
			lanCidrs: c.lanCidrs,
			lanPasswordless: c.lanPasswordless,
			wsPaths: c.wsPaths,
			pathRewrites: c.pathRewrites.map((pair) => [pair[0] ?? "", pair[1] ?? ""])
		};
	}
	/**
	* Apply a partial config update and persist it. `password` / `dshSecret`
	* are only written when a non-undefined value is supplied (empty string
	* clears). Returns the fresh status after the update.
	*/
	async updateConfig(partial) {
		await this.controller.updateConfig(partial);
		return this.controller.status();
	}
	/** Enable the bridge (persist `enabled: true` + start the listener). */
	async enable(port, dshPort) {
		const updates = { enabled: true };
		if (port !== void 0) updates.port = port;
		if (dshPort !== void 0) updates.dshPort = dshPort;
		await this.controller.updateConfig(updates);
		await this.controller.start();
		return this.controller.status();
	}
	/** Disable the bridge (persist `enabled: false` + stop the listener). */
	async disable() {
		await this.controller.updateConfig({ enabled: false });
		await this.controller.stop();
		return this.controller.status();
	}
};
/**
* Apply the `Remote` marker to a public instance method WITHOUT decorator
* syntax. tsdown/rolldown does not transform standard TC39 decorators, and
* Node cannot parse a raw `@Remote` token, so we replicate what the DSH
* `__esDecorate` transform emits: call `Remote(method, context)` with a
* hand-built context, then run the registered initializers with `this` bound
* to a dummy instance (so `Object.getPrototypeOf(this)` is the class
* prototype, where `mark()` records the Remote descriptor the Typert Gateway
* reads).
*/
function applyRemoteMarker(ctor, methodName) {
	const initializers = [];
	const context = {
		kind: "method",
		name: methodName,
		static: false,
		private: false,
		access: {
			has: (obj) => methodName in obj,
			get: (obj) => obj[methodName]
		},
		addInitializer: (fn) => {
			if (typeof fn === "function") initializers.push(fn);
		}
	};
	Remote(ctor.prototype[methodName], context);
	const dummy = Object.create(ctor.prototype);
	for (const init of initializers) init.call(dummy);
}
applyRemoteMarker(BridgeRemoteService, "status");
applyRemoteMarker(BridgeRemoteService, "getConfig");
applyRemoteMarker(BridgeRemoteService, "updateConfig");
applyRemoteMarker(BridgeRemoteService, "enable");
applyRemoteMarker(BridgeRemoteService, "disable");
/**
* The DSH plugin entry point. Registers the proxy bridge tool and manages
* the listener lifecycle.
*/
function proxyBridgePlugin(ctx, config) {
	const controller = createController(ctx, config);
	new BridgeRemoteService(ctx, controller);
	const tool = defineTool({
		name: "proxy_bridge",
		description: [
			"Manage the DSH proxy bridge — a reverse proxy on 0.0.0.0:3083 that relays HTTP + WebSocket to the DSH web server (127.0.0.1:3080). It sits behind nginx/TLS so the GUI is reachable from LAN and the internet. Use this tool whenever the user mentions the bridge, port 3083, LAN/internet access to DSH, or WS 403/401 errors through the proxy.",
			"",
			"COMMANDS:",
			"- status (default): show whether the bridge is running, its port, upstream, protocol (http/https), and auth mode. Read-only; safe to call anytime.",
			"- enable: start the bridge listener. Optional port (default 3083). Idempotent — no-op if already running.",
			"- disable: stop the bridge listener. Idempotent — no-op if already stopped.",
			"- restart: stop then start the bridge. Use after config changes that require a listener rebind (port change, TLS toggle).",
			"- config: update bridge settings. Accepts any subset of: port, dshPort, password, dshSecret, secureCookies, tlsEnabled, tlsDays, tlsHosts, lanCidrs, lanPasswordless. Changes persist across DSH restarts. A port/tls change takes effect on next restart (call restart after).",
			"",
			"CONFIG FIELDS:",
			"- port: bridge listen port (default 3083).",
			"- dshPort: upstream DSH port (default 3080).",
			"- password: bridge login password (min 8 chars; empty string clears).",
			"- dshSecret: DSH browser-session secret for auto-injecting DSH auth cookies so the GUI is pre-authenticated through the bridge.",
			"- secureCookies: add Secure flag to session cookies (enable when behind HTTPS).",
			"- tlsEnabled: enable self-signed TLS on the bridge (default false).",
			"- tlsDays: self-signed cert validity in days (default 365).",
			"- tlsHosts: SAN hostnames for the self-signed cert (e.g. [\"example.com\", \"192.168.1.100\"]).",
			"- lanCidrs: LAN CIDRs treated as trusted (e.g. [\"192.168.0.0/16\"]).",
			"- lanPasswordless: allow LAN/loopback sources to skip the bridge login (default false).",
			"",
			"TYPICAL FLOWS:",
			"- \"Is the bridge up?\" → status",
			"- \"Start/stop the bridge\" → enable / disable",
			"- \"Change the port to 3084\" → config port:3084, then restart",
			"- \"Enable TLS for example.com\" → config tlsEnabled:true tlsHosts:[\"example.com\"] secureCookies:true, then restart",
			"- \"WS 403 through the proxy\" → check status first; the bridge only forwards /api/remote.mux WS upgrades; verify dshSecret is set for cookie injection."
		].join("\n"),
		parameters: {
			command: {
				type: "string",
				enum: [
					"status",
					"enable",
					"disable",
					"restart",
					"config"
				],
				description: "Action to perform (default: status)."
			},
			port: {
				type: "integer",
				description: "Port to bind (enable/config only)."
			},
			dshPort: {
				type: "integer",
				description: "Upstream DSH port (enable/config only)."
			},
			password: {
				type: "string",
				description: "Bridge password (config only; empty string clears)."
			},
			dshSecret: {
				type: "string",
				description: "DSH browser-session secret for auto-injecting DSH auth cookies (config only)."
			},
			secureCookies: {
				type: "boolean",
				description: "Add Secure flag to session cookies (config only)."
			},
			tlsEnabled: {
				type: "boolean",
				description: "Enable self-signed TLS / HTTPS listener (config only)."
			},
			tlsDays: {
				type: "integer",
				description: "Self-signed certificate validity in days (config only)."
			},
			tlsHosts: {
				type: "array",
				items: { type: "string" },
				description: "Hosts for the self-signed certificate SAN (config only)."
			},
			lanCidrs: {
				type: "array",
				items: { type: "string" },
				description: "LAN CIDRs treated as trusted (config only)."
			},
			lanPasswordless: {
				type: "boolean",
				description: "Allow LAN/loopback sources to skip login (config only)."
			},
			wsPaths: {
				type: "array",
				items: { type: "string" },
				description: "WebSocket upgrade path whitelist (config only; empty = allow all). Default: [\"/api/remote.mux\"]."
			},
			pathRewrites: {
				type: "array",
				items: {
					type: "array",
					items: { type: "string" }
				},
				description: "Path prefix rewrites [from, to] (config only). Default: [[\"/sidebar/api/\", \"/api/\"]]."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					ok: { type: "boolean" },
					message: { type: "string" }
				}
			},
			render(_args, value) {
				return [{
					type: "text",
					text: value.message
				}];
			}
		},
		async execute(args) {
			const command = args.command ?? "status";
			const { port, dshPort, password, dshSecret, secureCookies, tlsEnabled, tlsDays, tlsHosts, lanCidrs, lanPasswordless, wsPaths, pathRewrites } = args;
			switch (command) {
				case "status": {
					const s = controller.status();
					const proto = s.tls ? "https" : "http";
					return {
						ok: true,
						message: s.running ? `Bridge running on 0.0.0.0:${s.port} → 127.0.0.1:${s.dshPort} (${proto})${s.hasPassword ? " (password protected)" : ""}` : `Bridge stopped (config: port=${s.port}, dshPort=${s.dshPort}, tls=${s.tls})`
					};
				}
				case "enable": {
					const updates = { enabled: true };
					if (port !== void 0) updates.port = port;
					if (dshPort !== void 0) updates.dshPort = dshPort;
					await controller.updateConfig(updates);
					await controller.start();
					const s = controller.status();
					const proto = s.tls ? "https" : "http";
					return {
						ok: true,
						message: `Bridge enabled on 0.0.0.0:${s.port} → 127.0.0.1:${s.dshPort} (${proto})`
					};
				}
				case "disable":
					await controller.updateConfig({ enabled: false });
					await controller.stop();
					return {
						ok: true,
						message: "Bridge disabled and stopped."
					};
				case "restart": {
					await controller.restart();
					const s = controller.status();
					return {
						ok: true,
						message: s.running ? `Bridge restarted on port ${s.port}.` : "Bridge is stopped."
					};
				}
				case "config": {
					const updates = {};
					if (port !== void 0) updates.port = port;
					if (dshPort !== void 0) updates.dshPort = dshPort;
					if (password !== void 0) {
						if (password.length > 0 && password.length < 8) return {
							ok: false,
							message: `Password must be at least 8 characters.`
						};
						updates.password = password;
					}
					if (dshSecret !== void 0) updates.dshSecret = dshSecret;
					if (secureCookies !== void 0) updates.secureCookies = secureCookies;
					if (tlsEnabled !== void 0) updates.tlsEnabled = tlsEnabled;
					if (tlsDays !== void 0) updates.tlsDays = tlsDays;
					if (tlsHosts !== void 0) updates.tlsHosts = tlsHosts;
					if (lanCidrs !== void 0) updates.lanCidrs = lanCidrs;
					if (lanPasswordless !== void 0) updates.lanPasswordless = lanPasswordless;
					if (wsPaths !== void 0) updates.wsPaths = wsPaths;
					if (pathRewrites !== void 0) updates.pathRewrites = pathRewrites;
					await controller.updateConfig(updates);
					const s = controller.status();
					const proto = s.tls ? "https" : "http";
					return {
						ok: true,
						message: `Config updated. Bridge ${s.running ? "running" : "stopped"} on port ${s.port} (${proto}).`
					};
				}
				default: return {
					ok: false,
					message: `Unknown command: ${command}`
				};
			}
		}
	});
	ctx.tools.register(tool);
	ctx.fiber.effect(() => {
		if (controller.config.enabled) controller.start();
		return async () => {
			await controller.stop();
		};
	}, "dsh-proxy-bridge: listener lifecycle");
}
//#endregion
export { BridgeRemoteService, Config, createController, proxyBridgePlugin as default, inject, name };

//# sourceMappingURL=index.mjs.map