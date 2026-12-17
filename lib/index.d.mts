import "@deepseek-ai/dsh-settings";
import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import z from "@deepseek-ai/schemastery";
import http from "node:http";
import net from "node:net";
import { Context } from "@deepseek-ai/cordis";
//#region src/config-fields.d.ts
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
declare const BridgeConfig: z<Schemastery.ObjectS<NoInfer<{
  /** Whether the bridge listener is active. */
  enabled: z<boolean, boolean, "defined">;
  /** Port to bind on (0.0.0.0). */
  port: z<number, number, "defined">;
  /** The loopback DSH web server port to forward to. */
  dshPort: z<number, number, "defined">;
  /** Optional password for the bridge's session gate. Empty = no password. */
  password: z<string, string, "defined">;
  /** Cookie name for the bridge session. */
  cookieName: z<string, string, "defined">;
  /** Cookie lifetime in days. */
  cookieMaxAgeDays: z<number, number, "defined">;
  /** DSH browser-session secret (base64url) for auto-injecting DSH auth cookies. */
  dshSecret: z<string, string, "defined">;
  /** Whether the ingress is encrypted (self TLS or a declared trusted terminator); adds `Secure` to cookies. */
  secureCookies: z<boolean, boolean, "defined">;
  /** Whether to enable self-signed TLS (HTTPS listener). */
  tlsEnabled: z<boolean, boolean, "defined">;
  /** Days for the self-signed certificate validity. */
  tlsDays: z<number, number, "defined">;
  /** Hosts to include in the self-signed certificate SAN. */
  tlsHosts: z<string[], string[], "defined">;
  /** LAN CIDRs that may be treated as trusted. */
  lanCidrs: z<string[], string[], "defined">;
  /** Whether LAN/loopback sources may skip the gateway login (explicit opt-in). */
  lanPasswordless: z<boolean, boolean, "defined">;
  /** WebSocket upgrade path whitelist (empty = allow all). */
  wsPaths: z<string[], string[], "defined">;
  pathRewrites: z<[(string | undefined)?, (string | undefined)?, ...any[]][], [(string | undefined)?, (string | undefined)?, ...any[]][], "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
  /** Whether the bridge listener is active. */
  enabled: z<boolean, boolean, "defined">;
  /** Port to bind on (0.0.0.0). */
  port: z<number, number, "defined">;
  /** The loopback DSH web server port to forward to. */
  dshPort: z<number, number, "defined">;
  /** Optional password for the bridge's session gate. Empty = no password. */
  password: z<string, string, "defined">;
  /** Cookie name for the bridge session. */
  cookieName: z<string, string, "defined">;
  /** Cookie lifetime in days. */
  cookieMaxAgeDays: z<number, number, "defined">;
  /** DSH browser-session secret (base64url) for auto-injecting DSH auth cookies. */
  dshSecret: z<string, string, "defined">;
  /** Whether the ingress is encrypted (self TLS or a declared trusted terminator); adds `Secure` to cookies. */
  secureCookies: z<boolean, boolean, "defined">;
  /** Whether to enable self-signed TLS (HTTPS listener). */
  tlsEnabled: z<boolean, boolean, "defined">;
  /** Days for the self-signed certificate validity. */
  tlsDays: z<number, number, "defined">;
  /** Hosts to include in the self-signed certificate SAN. */
  tlsHosts: z<string[], string[], "defined">;
  /** LAN CIDRs that may be treated as trusted. */
  lanCidrs: z<string[], string[], "defined">;
  /** Whether LAN/loopback sources may skip the gateway login (explicit opt-in). */
  lanPasswordless: z<boolean, boolean, "defined">;
  /** WebSocket upgrade path whitelist (empty = allow all). */
  wsPaths: z<string[], string[], "defined">;
  pathRewrites: z<[(string | undefined)?, (string | undefined)?, ...any[]][], [(string | undefined)?, (string | undefined)?, ...any[]][], "defined">;
}>>, "plain">;
type BridgeConfigValue = Schemastery.TypeT<typeof BridgeConfig>;
/**
 * Redacted view of the bridge config exposed to the web client. Secrets
 * (password, dshSecret) are never sent in cleartext — only a `has*` flag —
 * so the configuration card can show "set / empty" without leaking them.
 * Lives here (not in index.ts) so the client bundle can import it without
 * pulling in host-only code (http/net/crypto).
 */
interface BridgeConfigView {
  /** Plugin version (from package.json), shown in the config card badge. */
  version: string;
  enabled: boolean;
  port: number;
  dshPort: number;
  hasPassword: boolean;
  cookieName: string;
  cookieMaxAgeDays: number;
  hasDshSecret: boolean;
  secureCookies: boolean;
  tlsEnabled: boolean;
  tlsDays: number;
  tlsHosts: string[];
  lanCidrs: string[];
  lanPasswordless: boolean;
  wsPaths: string[];
  pathRewrites: [string, string][];
}
//#endregion
//#region src/auth.d.ts
/**
 * Authentication primitives for the proxy bridge: source-IP classification
 * (loopback / lan / internet), HMAC-signed session cookies, and an in-memory
 * per-source login rate limiter.
 *
 * @module @painclown/dsh-proxy-bridge/auth
 */
/** The three trust tiers a request source can fall into. */
type SourceClass = 'loopback' | 'lan' | 'internet';
//#endregion
//#region src/state.d.ts
interface PasswordRecord {
  /** Hex scrypt-derived key. */
  hash: string;
  /** Hex salt. */
  salt: string;
}
interface BridgeState {
  /** Base64 cookie-signing secret (32 random bytes). */
  cookieSecret: string;
  /** scrypt password record, absent when no password is set. */
  password?: PasswordRecord;
  /**
   * Session revocation epoch. Every issued login cookie carries the epoch it
   * was signed under; a cookie whose epoch differs from the current one is
   * rejected. Setting or clearing the password increments the epoch.
   */
  sessionEpoch: number;
  /**
   * Revoked session ids, each mapped to the epoch millis at which that
   * session's own cookie expires.
   */
  revokedSessions?: Record<string, number>;
}
//#endregion
//#region src/tls.d.ts
/**
 * Self-signed TLS certificate management for the proxy bridge.
 *
 * @module @painclown/dsh-proxy-bridge/tls
 */
/** PEM cert/key material for an HTTPS listener. */
interface TlsMaterial {
  cert: string;
  key: string;
}
//#endregion
//#region src/proxy.d.ts
/** Configuration the proxy needs at listen time. */
interface ProxyConfig {
  /** Port to bind on (0.0.0.0, dual-stack). */
  port: number;
  /** The loopback DSH web server port to forward to. */
  dshPort: number;
  /** Optional password for the bridge's own session gate. */
  password?: string;
  /** Cookie name for the bridge session. */
  cookieName: string;
  /** Cookie lifetime in days. */
  cookieMaxAgeDays: number;
  /** DSH browser-session secret (base64url) for auto-injecting DSH auth cookies. */
  dshSecret?: string;
  /** Whether the ingress is encrypted (self TLS or a declared trusted terminator); adds `Secure` to cookies. */
  secureCookies: boolean;
  /** PEM cert/key material; when present the listener speaks HTTPS (and sends HSTS). */
  tls?: TlsMaterial;
  /** LAN CIDRs that may be treated as trusted (descriptive; see `lanPasswordless`). */
  lanCidrs: readonly string[];
  /** Whether LAN/loopback sources may skip the gateway login (explicit opt-in). */
  lanPasswordless: boolean;
  /**
   * WebSocket upgrade path whitelist. When non-empty, only these paths are
   * relayed; all other WS upgrades are rejected with 404. Empty = allow all.
   */
  wsPaths: readonly string[];
  /** Optional request logger for non-2xx responses. */
  log?: (level: 'info' | 'warn' | 'error', message: string) => void;
  /**
   * Path prefix rewrites applied to the upstream path. Each entry is
   * [from, to] — the first match wins. Default: [['/sidebar/api/', '/api/']].
   */
  pathRewrites?: readonly (readonly [string, string])[];
  /** Optional injectable source classifier (integration tests emulate LAN/internet). */
  classifySource?: (req: http.IncomingMessage) => SourceClass;
  /** Persistent state (cookie secret, password hash, session epoch). */
  state: BridgeState;
  /** Called after the bridge revokes a session itself (sign-out), so the plugin can persist state. */
  onStateChange?: (state: BridgeState) => void;
}
/**
 * The bridge proxy server. Forwards HTTP requests and relays WebSocket
 * upgrades to the loopback DSH server. No same-site fence — the upstream
 * terminator (nginx) is trusted for access control.
 */
declare class ProxyBridge {
  private server;
  private config;
  private running;
  private readonly rateLimiter;
  /** Keep-alive connection pool for upstream DSH requests. */
  private readonly agent;
  /** Circuit breaker: 5 consecutive failures → 30 s open. */
  private readonly breaker;
  /** Active WebSocket sockets, destroyed on graceful shutdown. */
  private readonly activeSockets;
  /** In-flight HTTP request count for graceful shutdown. */
  private inFlight;
  /** Basic metrics. */
  private metrics;
  constructor(config: ProxyConfig);
  /** Start listening. Resolves when the server is bound. */
  listen(): Promise<void>;
  /**
   * Graceful shutdown: stop accepting new connections, destroy active WS
   * sockets, wait for in-flight HTTP requests to drain (up to 5 s), then
   * tear down the connection pool.
   */
  close(): Promise<void>;
  /** Whether the server is currently listening. */
  get isRunning(): boolean;
  /** The bound port (useful when port 0 was requested). */
  get address(): net.AddressInfo | null;
  private sourceOf;
  private hasValidAuth;
  private requiresLogin;
  private handleHttp;
  private handleLogin;
  private handleLogout;
  private forwardToDsh;
  private handleUpgrade;
}
//#endregion
//#region src/index.d.ts
/** Plugin identifier for the DSH bundle. */
declare const name = "dsh-proxy-bridge";
/**
 * Services this plugin requires from the DSH runtime. Note: `logger` is NOT
 * listed here — it's assigned directly on the base context (`ctx.logger`),
 * so property lookup resolves it immediately without going through the
 * inject-gated service path. Only genuinely injected services (like `tools`)
 * need to be declared.
 */
declare const inject: string[];
/**
 * cordis only validates/passes through the loader's YAML `config:` block as
 * the plugin's second constructor argument when the plugin exposes a
 * `Config` schema (checked via plugin.Config["~standard"].validate). Without
 * this, cordis.patch.yml's `config: { enabled: true, port: 3083, ... }` is
 * silently discarded and the plugin always boots with hardcoded defaults.
 */
declare const Config: typeof BridgeConfig;
/** The bridge controller: owns the proxy lifecycle and config. */
interface BridgeController {
  bridge: ProxyBridge | null;
  config: BridgeConfigValue;
  state: BridgeState;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  updateConfig: (partial: Partial<BridgeConfigValue>) => Promise<void>;
  status: () => {
    running: boolean;
    port: number;
    dshPort: number;
    hasPassword: boolean;
    tls: boolean;
  };
}
/**
 * Create the bridge controller that manages the proxy lifecycle.
 *
 * Config precedence (lowest to highest): hardcoded defaults, the
 * loader-supplied `initialConfig` (the YAML `config:` block in
 * cordis.patch.yml / bundle insert), then anything already persisted in
 * SettingsService (so `proxy_bridge config` calls survive a reload without
 * being clobbered by the YAML every restart).
 */
declare function createController(ctx: Context, initialConfig?: Partial<BridgeConfigValue>): BridgeController;
/**
 * Host service backing the generated `ctx.remote.bridge` namespace. The web
 * configuration card (src/client) reads and writes the bridge through this
 * service over the Typert WebSocket RPC — there is no raw HTTP endpoint.
 *
 * The constructor self-registers with the Typert Gateway (inherited from
 * `TypertRemoteService`), so instantiating it in the plugin body is enough
 * for the client to reach `ctx.remote.bridge.*`.
 */
declare class BridgeRemoteService extends TypertRemoteService {
  private readonly controller;
  constructor(ctx: Context, controller: BridgeController);
  /** Current bridge status (running state, ports, protocol, auth mode). */
  status(): {
    running: boolean;
    port: number;
    dshPort: number;
    hasPassword: boolean;
    tls: boolean;
  };
  /** Redacted config view for the configuration card form. */
  getConfig(): BridgeConfigView;
  /**
   * Apply a partial config update and persist it. `password` / `dshSecret`
   * are only written when a non-undefined value is supplied (empty string
   * clears). Returns the fresh status after the update.
   */
  updateConfig(partial: Partial<BridgeConfigValue>): Promise<{
    running: boolean;
    port: number;
    dshPort: number;
    hasPassword: boolean;
    tls: boolean;
  }>;
  /** Enable the bridge (persist `enabled: true` + start the listener). */
  enable(port?: number, dshPort?: number): Promise<{
    running: boolean;
    port: number;
    dshPort: number;
    hasPassword: boolean;
    tls: boolean;
  }>;
  /** Disable the bridge (persist `enabled: false` + stop the listener). */
  disable(): Promise<{
    running: boolean;
    port: number;
    dshPort: number;
    hasPassword: boolean;
    tls: boolean;
  }>;
}
/**
 * The DSH plugin entry point. Registers the proxy bridge tool and manages
 * the listener lifecycle.
 */
declare function proxyBridgePlugin(ctx: Context, config?: Partial<BridgeConfigValue>): void;
declare namespace proxyBridgePlugin {
  var inject: string[];
  var Config: z<Schemastery.ObjectS<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    port: z<number, number, "defined">;
    dshPort: z<number, number, "defined">;
    password: z<string, string, "defined">;
    cookieName: z<string, string, "defined">;
    cookieMaxAgeDays: z<number, number, "defined">;
    dshSecret: z<string, string, "defined">;
    secureCookies: z<boolean, boolean, "defined">;
    tlsEnabled: z<boolean, boolean, "defined">;
    tlsDays: z<number, number, "defined">;
    tlsHosts: z<string[], string[], "defined">;
    lanCidrs: z<string[], string[], "defined">;
    lanPasswordless: z<boolean, boolean, "defined">;
    wsPaths: z<string[], string[], "defined">;
    pathRewrites: z<[(string | undefined)?, (string | undefined)?, ...any[]][], [(string | undefined)?, (string | undefined)?, ...any[]][], "defined">;
  }>>, Schemastery.ObjectT<NoInfer<{
    enabled: z<boolean, boolean, "defined">;
    port: z<number, number, "defined">;
    dshPort: z<number, number, "defined">;
    password: z<string, string, "defined">;
    cookieName: z<string, string, "defined">;
    cookieMaxAgeDays: z<number, number, "defined">;
    dshSecret: z<string, string, "defined">;
    secureCookies: z<boolean, boolean, "defined">;
    tlsEnabled: z<boolean, boolean, "defined">;
    tlsDays: z<number, number, "defined">;
    tlsHosts: z<string[], string[], "defined">;
    lanCidrs: z<string[], string[], "defined">;
    lanPasswordless: z<boolean, boolean, "defined">;
    wsPaths: z<string[], string[], "defined">;
    pathRewrites: z<[(string | undefined)?, (string | undefined)?, ...any[]][], [(string | undefined)?, (string | undefined)?, ...any[]][], "defined">;
  }>>, "plain">;
}
//#endregion
export { BridgeRemoteService, Config, createController, proxyBridgePlugin as default, inject, name };
//# sourceMappingURL=index.d.mts.map