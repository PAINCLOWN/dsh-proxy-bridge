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

import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import crypto from 'node:crypto'
import { randomBytes } from 'node:crypto'
import type { Duplex } from 'node:stream'
import type { IncomingHttpHeaders, OutgoingHttpHeaders } from 'node:http'
import {
  classifySource,
  RateLimiter,
  signCookie,
  verifySession,
  type SourceClass,
} from './auth.ts'
import {
  type BridgeState,
  verifyPassword,
  revokeSession,
  isSessionRevoked,
  saveState,
} from './state.ts'
import {
  LOGIN_PATH,
  LOGOUT_PATH,
  readBody,
  serveLoginGet,
  serveLoginError,
  serveRateLimited,
} from './login.ts'
import type { TlsMaterial } from './tls.ts'

/** Configuration the proxy needs at listen time. */
export interface ProxyConfig {
  /** Port to bind on (0.0.0.0, dual-stack). */
  port: number
  /** The loopback DSH web server port to forward to. */
  dshPort: number
  /** Optional password for the bridge's own session gate. */
  password?: string
  /** Cookie name for the bridge session. */
  cookieName: string
  /** Cookie lifetime in days. */
  cookieMaxAgeDays: number
  /** DSH browser-session secret (base64url) for auto-injecting DSH auth cookies. */
  dshSecret?: string
  /** Whether the ingress is encrypted (self TLS or a declared trusted terminator); adds `Secure` to cookies. */
  secureCookies: boolean
  /** PEM cert/key material; when present the listener speaks HTTPS (and sends HSTS). */
  tls?: TlsMaterial
  /** LAN CIDRs that may be treated as trusted (descriptive; see `lanPasswordless`). */
  lanCidrs: readonly string[]
  /** Whether LAN/loopback sources may skip the gateway login (explicit opt-in). */
  lanPasswordless: boolean
  /**
   * WebSocket upgrade path whitelist. When non-empty, only these paths are
   * relayed; all other WS upgrades are rejected with 404. Empty = allow all.
   */
  wsPaths: readonly string[]
  /** Optional request logger for non-2xx responses. */
  log?: (level: 'info' | 'warn' | 'error', message: string) => void
  /**
   * Path prefix rewrites applied to the upstream path. Each entry is
   * [from, to] — the first match wins. Default: [['/sidebar/api/', '/api/']].
   */
  pathRewrites?: readonly (readonly [string, string])[]
  /** Optional injectable source classifier (integration tests emulate LAN/internet). */
  classifySource?: (req: http.IncomingMessage) => SourceClass
  /** Persistent state (cookie secret, password hash, session epoch). */
  state: BridgeState
  /** Called after the bridge revokes a session itself (sign-out), so the plugin can persist state. */
  onStateChange?: (state: BridgeState) => void
}

/** Hop-by-hop headers a proxy must not forward (RFC 9110 §7.6.1). */
const HOP_BY_HOP = new Set([
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
])

/** Headers that control the connection itself; kept only for WS upgrades. */
const UPGRADE_HEADERS = new Set(['connection', 'upgrade'])

/** Forwarding headers from the upstream proxy — drop them, we re-derive. */
const FORWARDING_HEADERS = new Set([
  'forwarded',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-forwarded-port',
  'x-forwarded-proto',
  'x-real-ip',
])

/**
 * Build the outbound headers for one relayed request: rewrite Host/Origin to
 * the loopback DSH port, drop hop-by-hop and caller-supplied forwarding headers.
 * When `keepUpgrade` is true (WS upgrade), connection/upgrade headers are preserved.
 */
export function buildUpstreamHeaders(
  headers: IncomingHttpHeaders,
  dshPort: number,
  keepUpgrade: boolean,
): OutgoingHttpHeaders {
  const out: OutgoingHttpHeaders = { ...headers }
  out.host = `127.0.0.1:${dshPort}`
  if (typeof out.origin === 'string') {
    out.origin = `http://127.0.0.1:${dshPort}`
  }
  for (const name of HOP_BY_HOP) delete out[name]
  for (const name of UPGRADE_HEADERS) {
    if (!keepUpgrade) delete out[name]
  }
  for (const name of FORWARDING_HEADERS) delete out[name]
  return out
}

// --- DSH auth cookie generation ---

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64urlDecode(str: string): Buffer {
  let s = str.replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  return Buffer.from(s, 'base64')
}

/** DSH cookie name: `dsh-auth-` + base64url(sha256(authority)). */
// sha256 per request adds up on hot paths (every request checks whether the
// client already carries a DSH cookie), so cache the name per authority.
const dshCookieNameCache = new Map<string, string>()

function dshCookieName(authority: string): string {
  let name = dshCookieNameCache.get(authority)
  if (name === undefined) {
    name = 'dsh-auth-' + base64url(crypto.createHash('sha256').update(authority).digest())
    dshCookieNameCache.set(authority, name)
  }
  return name
}

/** Encode a DSH browser-session cookie: `v1.<base64url(JSON)>.<base64url(HMAC)>`. */
function dshEncodeCookie(payload: Record<string, unknown>, secretB64: string): string {
  const secret = base64urlDecode(secretB64)
  const body = base64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = base64url(crypto.createHmac('sha256', secret).update(body).digest())
  return `v1.${body}.${sig}`
}

/** Generate a DSH auth cookie for the given authority and secret. */
const dshCookieCache = new Map<string, { t: number; v: string }>()
export function generateDshCookie(dshPort: number, secretB64: string): string {
  // Reuse one cookie per (port, secret) for 24h: DSH registers every distinct
  // cookie as a new device in .credentials.yaml, so minting one per request floods it.
  const key = `${dshPort}:${secretB64}`
  const hit = dshCookieCache.get(key)
  if (hit && Date.now() - hit.t < 86_400_000) return hit.v
  const v = mintDshCookie(dshPort, secretB64)
  dshCookieCache.set(key, { t: Date.now(), v })
  return v
}

function mintDshCookie(dshPort: number, secretB64: string): string {
  const authority = `127.0.0.1:${dshPort}`
  const now = Date.now()
  const maxAge = 30 * 86400 * 1000
  const payload = { version: 1, authority, issuedAt: now, expiresAt: now + maxAge }
  const value = dshEncodeCookie(payload, secretB64)
  return `${dshCookieName(authority)}=${value}`
}

/** Apply configured path rewrites to the upstream path. */
function rewritePath(path: string, rewrites: readonly (readonly [string, string])[] | undefined): string {
  if (!rewrites || rewrites.length === 0) return path
  for (const [from, to] of rewrites) {
    if (path.startsWith(from)) return to + path.slice(from.length)
  }
  return path
}

/** Check if a request already carries a DSH auth cookie (exact name match). */
function hasDshCookie(req: http.IncomingMessage, dshPort: number): boolean {
  const cookieHeader = req.headers.cookie
  if (!cookieHeader) return false
  const expectedName = dshCookieName(`127.0.0.1:${dshPort}`)
  return cookieHeader.split(';').some((segment) => {
    const at = segment.indexOf('=')
    return at !== -1 && segment.slice(0, at).trim() === expectedName
  })
}

// --- Cookie helpers ---

/** Build the Set-Cookie header for a bridge session. */
function sessionCookie(
  name: string,
  value: string,
  maxAgeDays: number,
  secure: boolean,
): string {
  const maxAge = maxAgeDays * 86400
  const attrs = `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`
  return secure ? `${attrs}; Secure` : attrs
}

/** Extract a cookie value by name from a Cookie header. */
function cookieValue(headerValue: string, name: string): string | undefined {
  for (const segment of headerValue.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1 || segment.slice(0, at).trim() !== name) continue
    return segment.slice(at + 1).trim()
  }
  return undefined
}

/**
 * Simple circuit breaker for upstream DSH connections. After `threshold`
 * consecutive failures the breaker opens for `cooldownMs`, short-circuiting
 * requests with 503 instead of attempting new TCP connections.
 */
export class CircuitBreaker {
  private failures = 0
  private state: 'closed' | 'open' | 'half-open' = 'closed'
  private openedAt = 0
  /** True while a half-open probe request is in flight. */
  private probing = false
  private probedAt = 0
  constructor(private readonly threshold: number, private readonly cooldownMs: number) {}

  /** Returns true if the request should be allowed through. */
  allow(): boolean {
    const now = Date.now()
    if (this.state === 'closed') return true
    if (this.state === 'open') {
      if (now - this.openedAt >= this.cooldownMs) {
        this.state = 'half-open'
        this.probing = true
        this.probedAt = now
        return true
      }
      return false
    }
    // half-open: allow a single probe; concurrent requests short-circuit
    // until the probe resolves. If the probe never resolves (hung socket),
    // re-probe once the cooldown has elapsed so the breaker cannot wedge.
    if (!this.probing || now - this.probedAt >= this.cooldownMs) {
      this.probing = true
      this.probedAt = now
      return true
    }
    return false
  }

  recordSuccess(): void {
    this.failures = 0
    this.probing = false
    this.state = 'closed'
  }

  recordFailure(): void {
    this.probing = false
    this.failures++
    if (this.state === 'half-open' || this.failures >= this.threshold) {
      this.state = 'open'
      this.openedAt = Date.now()
    }
  }

  get isOpen(): boolean {
    return this.state === 'open'
  }
}

/**
 * The bridge proxy server. Forwards HTTP requests and relays WebSocket
 * upgrades to the loopback DSH server. No same-site fence — the upstream
 * terminator (nginx) is trusted for access control.
 */
export class ProxyBridge {
  private server: http.Server | https.Server | null = null
  private config: ProxyConfig
  private running = false
  private readonly rateLimiter = new RateLimiter(5, 60_000)
  /** Keep-alive connection pool for upstream DSH requests. */
  private readonly agent = new http.Agent({ keepAlive: true, maxSockets: 50, maxTotalSockets: 100 })
  /** Circuit breaker: 5 consecutive failures → 30 s open. */
  private readonly breaker = new CircuitBreaker(5, 30_000)
  /** Active WebSocket sockets, destroyed on graceful shutdown. */
  private readonly activeSockets = new Set<net.Socket>()
  /** In-flight HTTP request count for graceful shutdown. */
  private inFlight = 0
  /** Basic metrics. */
  private metrics = { requests: 0, totalLatencyMs: 0, wsConnections: 0 }

  constructor(config: ProxyConfig) {
    this.config = config
  }

  /** Start listening. Resolves when the server is bound. */
  async listen(): Promise<void> {
    if (this.running) return
    this.running = true

    const { port, dshPort, secureCookies, tls } = this.config

    const server = tls
      ? https.createServer({ cert: tls.cert, key: tls.key }, (req, res) => this.handleHttp(req, res))
      : http.createServer((req, res) => this.handleHttp(req, res))

    server.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head)
    })

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '0.0.0.0', () => {
        server.removeListener('error', reject)
        resolve()
      })
    })

    this.server = server
  }

  /**
   * Graceful shutdown: stop accepting new connections, destroy active WS
   * sockets, wait for in-flight HTTP requests to drain (up to 5 s), then
   * tear down the connection pool.
   */
  async close(): Promise<void> {
    if (!this.server) return
    this.running = false

    // Destroy active WebSocket sockets so server.close() can complete.
    for (const socket of this.activeSockets) {
      socket.destroy()
    }
    this.activeSockets.clear()

    // Stop accepting new connections; wait for in-flight HTTP to drain.
    await new Promise<void>((resolve) => {
      const deadline = Date.now() + 5_000
      const timer = setInterval(() => {
        if (this.inFlight === 0 || Date.now() >= deadline) {
          clearInterval(timer)
          resolve()
        }
      }, 50)
      this.server!.close(() => {
        clearInterval(timer)
        resolve()
      })
    })
    this.server = null
    this.agent.destroy()
  }

  /** Whether the server is currently listening. */
  get isRunning(): boolean {
    return this.running
  }

  /** The bound port (useful when port 0 was requested). */
  get address(): net.AddressInfo | null {
    const addr = this.server?.address()
    return addr && typeof addr === 'object' ? addr : null
  }

  // --- Auth helpers ---

  private sourceOf(req: http.IncomingMessage): SourceClass {
    const classifier = this.config.classifySource
    if (classifier !== undefined) return classifier(req)
    return classifySource(req.socket.remoteAddress, this.config.lanCidrs)
  }

  private hasValidAuth(req: http.IncomingMessage): boolean {
    const { state, cookieName, secureCookies } = this.config
    const cookieHeader = req.headers.cookie
    if (!cookieHeader) return false
    const value = cookieValue(cookieHeader, cookieName)
    if (value === undefined) return false
    const claims = verifySession(state.cookieSecret, value, Date.now(), state.sessionEpoch)
    if (claims === undefined) return false
    if (isSessionRevoked(state, claims.sid)) return false
    return true
  }

  private requiresLogin(req: http.IncomingMessage): boolean {
    if (this.config.password === undefined) return false
    const source = this.sourceOf(req)
    if (source === 'loopback' || source === 'lan') {
      if (this.config.lanPasswordless) return false
    }
    return true
  }

  // --- HTTP handler ---

  private handleHttp(req: http.IncomingMessage, res: http.ServerResponse): void {
    try {
      const url = new URL(req.url ?? '/', 'http://bridge.invalid')
      const path = url.pathname

      // HSTS for HTTPS listeners.
      if (this.config.tls !== undefined) {
        res.setHeader('strict-transport-security', 'max-age=31536000; includeSubDomains')
      }

      // Health check — no auth required, for nginx upstream probes.
      if (path === '/__bridge/health' && req.method === 'GET') {
        const avgLatency = this.metrics.requests > 0
          ? Math.round(this.metrics.totalLatencyMs / this.metrics.requests)
          : 0
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({
          ok: true,
          uptime: Math.round(process.uptime()),
          port: this.address?.port ?? this.config.port,
          inFlight: this.inFlight,
          wsConnections: this.activeSockets.size,
          metrics: {
            requests: this.metrics.requests,
            avgLatencyMs: avgLatency,
            wsConnectionsTotal: this.metrics.wsConnections,
          },
          circuitBreaker: this.breaker.isOpen ? 'open' : 'closed',
        }))
        return
      }

      // Login GET.
      if (path === LOGIN_PATH && req.method === 'GET') {
        serveLoginGet(res)
        return
      }

      // Login POST.
      if (path === LOGIN_PATH && req.method === 'POST') {
        this.handleLogin(req, res)
        return
      }

      // Logout.
      if (path === LOGOUT_PATH && req.method === 'POST') {
        this.handleLogout(req, res)
        return
      }

      // Everything else requires a valid session.
      if (this.requiresLogin(req) && !this.hasValidAuth(req)) {
        serveLoginGet(res)
        return
      }

      // Forward to DSH.
      this.forwardToDsh(req, res)
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { 'content-type': 'text/plain' })
      }
      res.end(`Internal error: ${(err as Error).message}`)
    }
  }

  private async handleLogin(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const source = this.sourceOf(req)
    const key = req.socket.remoteAddress ?? 'unknown'

    if (!this.rateLimiter.allow(key)) {
      serveRateLimited(res)
      return
    }

    const body = await readBody(req, 4096, res)
    if (body === undefined) return

    const params = new URLSearchParams(body)
    const submitted = params.get('password') ?? ''
    const { state, cookieName, cookieMaxAgeDays, secureCookies } = this.config

    const password = this.config.password
    if (password !== undefined && await verifyPassword(state, submitted)) {
      const sid = randomBytes(16).toString('base64url')
      const maxAgeMs = cookieMaxAgeDays * 86400 * 1000
      const value = signCookie(state.cookieSecret, Date.now() + maxAgeMs, state.sessionEpoch, sid)
      res.writeHead(302, {
        location: '/',
        'set-cookie': sessionCookie(cookieName, value, cookieMaxAgeDays, secureCookies),
      })
      res.end()
    } else {
      serveLoginError(res, '密码错误')
    }
  }

  private handleLogout(req: http.IncomingMessage, res: http.ServerResponse): void {
    const { state, cookieName, secureCookies } = this.config
    const cookieHeader = req.headers.cookie
    if (cookieHeader) {
      const value = cookieValue(cookieHeader, cookieName)
      if (value !== undefined) {
        const claims = verifySession(state.cookieSecret, value, Date.now(), state.sessionEpoch)
        if (claims?.sid !== undefined) {
          const newState = revokeSession(state, claims.sid, claims.exp)
          this.config.onStateChange?.(newState)
        }
      }
    }
    res.writeHead(302, {
      location: LOGIN_PATH,
      'set-cookie': `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secureCookies ? '; Secure' : ''}`,
    })
    res.end()
  }

  // --- Forward to DSH ---

  private forwardToDsh(req: http.IncomingMessage, res: http.ServerResponse): void {
    const { dshPort, dshSecret } = this.config
    this.inFlight++
    const startTime = Date.now()
    // 'close' fires on normal completion and on client abort; 'finish' alone
    // misses aborts and leaks inFlight. Guard so the counters update once.
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      this.inFlight--
      this.metrics.requests++
      this.metrics.totalLatencyMs += Date.now() - startTime
    }
    res.on('close', done)
    res.on('error', done)

    // Circuit breaker: short-circuit when upstream is down.
    if (!this.breaker.allow()) {
      if (!res.headersSent) {
        res.writeHead(503, { 'content-type': 'text/plain', 'retry-after': '30' })
      }
      res.end('Service Unavailable: upstream DSH is down (circuit open)')
      return
    }

    const headers = buildUpstreamHeaders(req.headers, dshPort, false)

    // Inject DSH auth cookie if the client doesn't already have one.
    if (dshSecret && !hasDshCookie(req, dshPort)) {
      const dshCookie = generateDshCookie(dshPort, dshSecret)
      headers.cookie = headers.cookie ? `${headers.cookie}; ${dshCookie}` : dshCookie
    }

    // Apply configured path rewrites.
    const upstreamPath = rewritePath(req.url ?? '/', this.config.pathRewrites)

    // Zero-copy: pipe the request body straight through instead of buffering
    // it in memory. This keeps large uploads from exhausting heap.
    const upstreamReq = http.request(
      {
        hostname: '127.0.0.1',
        port: dshPort,
        path: upstreamPath,
        method: req.method,
        headers,
        agent: this.agent,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode ?? 502
        if (status < 500) this.breaker.recordSuccess()
        else this.breaker.recordFailure()
        if (status >= 400) {
          this.config.log?.('warn', `${req.method} ${upstreamPath} → ${status}`)
        }
        const resHeaders: OutgoingHttpHeaders = { ...upstreamRes.headers }
        delete resHeaders['transfer-encoding']
        res.writeHead(status, resHeaders)
        upstreamRes.pipe(res)
        // Client went away mid-response: drop the upstream socket so it
        // returns to (or leaves) the pool instead of being held open.
        res.on('close', () => {
          if (!upstreamRes.complete) upstreamRes.destroy()
        })
      },
    )
    // Client aborted before the upstream finished: cancel the upstream request.
    res.on('close', () => {
      if (!res.writableFinished) upstreamReq.destroy()
    })
    upstreamReq.on('error', (err: Error) => {
      this.breaker.recordFailure()
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'text/plain' })
      }
      res.end(`Bad Gateway: ${err.message}`)
      req.destroy()
    })
    req.on('error', () => {
      upstreamReq.destroy()
    })
    req.pipe(upstreamReq)
  }

  // --- WebSocket upgrade relay ---

  private handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void {
    try {
      if (this.requiresLogin(req) && !this.hasValidAuth(req)) {
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
        socket.end()
        return
      }

      const { dshPort, dshSecret, wsPaths, pathRewrites } = this.config

      // Apply configured path rewrites for WS upgrades too.
      const upstreamPath = rewritePath(req.url ?? '/', pathRewrites)

      // WS path whitelist: reject paths not in the allow-list.
      if (wsPaths.length > 0) {
        const pathname = new URL(upstreamPath, 'http://bridge.invalid').pathname
        if (!wsPaths.includes(pathname)) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
          socket.end()
          return
        }
      }

      const headers = buildUpstreamHeaders(req.headers, dshPort, true)

      // Inject DSH auth cookie for WS upgrades.
      if (dshSecret && !hasDshCookie(req, dshPort)) {
        const dshCookie = generateDshCookie(dshPort, dshSecret)
        headers.cookie = headers.cookie ? `${headers.cookie}; ${dshCookie}` : dshCookie
      }

      // Build the raw upgrade request.
      const rawHeaders = Object.entries(headers)
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
        .join('\r\n')
      const requestLine = `${req.method ?? 'GET'} ${upstreamPath} HTTP/1.1\r\n${rawHeaders}\r\n\r\n`

      const upstream = net.connect({ host: '127.0.0.1', port: dshPort })

      // Handshake timeout: if upstream never answers the upgrade request,
      // fail fast instead of pinning both sockets open indefinitely.
      let handshakeSettled = false
      const handshakeTimer = setTimeout(() => {
        if (handshakeSettled) return
        handshakeSettled = true
        upstream.destroy()
        if (!socket.destroyed) {
          socket.write('HTTP/1.1 504 Gateway Timeout\r\nConnection: close\r\n\r\n')
          socket.end()
        }
      }, 15_000)

      // Client hung up before the handshake completed: release the upstream
      // socket instead of letting it linger.
      socket.on('close', () => upstream.destroy())

      upstream.on('connect', () => {
        upstream.write(requestLine)
        if (head.length > 0) upstream.write(head)
      })

      // Buffer the upstream's first response to inspect the status line.
      let buf = Buffer.alloc(0)
      const onData = (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk])
        const headerEnd = buf.indexOf('\r\n\r\n')
        if (headerEnd === -1) return

        const headerBlock = buf.slice(0, headerEnd).toString()
        const statusLine = headerBlock.split('\r\n')[0]
        const statusCode = parseInt(statusLine.split(' ')[1] ?? '0', 10)
        upstream.removeListener('data', onData)
        handshakeSettled = true
        clearTimeout(handshakeTimer)

        if (statusCode === 101) {
          // Forward the complete 101 response (headers + any body) to the client,
          // then splice the sockets for bidirectional relay.
          socket.write(buf)
          upstream.pipe(socket)
          socket.pipe(upstream)
          upstream.on('error', () => socket.destroy())
          socket.on('error', () => upstream.destroy())
          upstream.on('close', () => socket.destroy())
          socket.on('close', () => upstream.destroy())
        } else {
          // Upgrade rejected — forward the error response.
          socket.write(buf)
          upstream.pipe(socket)
          upstream.on('end', () => socket.end())
          upstream.on('error', () => socket.destroy())
          socket.on('error', () => upstream.destroy())
        }
      }
      upstream.on('data', onData)

      // Track the socket for graceful shutdown and metrics.
      const wsSocket = socket as net.Socket
      this.activeSockets.add(wsSocket)
      this.metrics.wsConnections++
      const cleanup = () => this.activeSockets.delete(wsSocket)
      wsSocket.on('close', cleanup)
      ;(upstream as net.Socket).on('close', cleanup)

      upstream.on('error', (err: Error) => {
        if (handshakeSettled) return
        handshakeSettled = true
        clearTimeout(handshakeTimer)
        if (!socket.destroyed) {
          socket.write('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n')
          socket.end(`Bridge upstream error: ${err.message}\r\n`)
        }
      })

      socket.on('error', () => {
        upstream.destroy()
      })
    } catch (err) {
      if (!socket.destroyed) {
        socket.write('HTTP/1.1 500 Internal Server Error\r\nConnection: close\r\n\r\n')
        socket.end()
      }
    }
  }
}
