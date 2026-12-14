/**
 * @painclown/dsh-proxy-bridge — a lightweight reverse-proxy bridge for the
 * DeepSeek Harness web GUI, designed to sit behind a TLS-terminating reverse
 * proxy (nginx).
 *
 * Solves the WebSocket Origin/Host mismatch that breaks WS connections through
 * nginx → gateway → DSH chains. Unlike the LAN gateway, it trusts the upstream
 * terminator and skips the strict same-site fence, so WS upgrades relay cleanly.
 *
 * The bridge:
 * - Binds to a configurable port (default 3083) on 0.0.0.0
 * - Forwards all HTTP requests to the loopback DSH server (default 3080)
 * - Relays WebSocket upgrades by splicing sockets to the upstream
 * - Rewrites Host/Origin to the loopback DSH port
 * - Optionally enforces a password gate (second layer on top of nginx)
 * - Auto-injects DSH auth cookies from the browser-session secret
 * - Supports self-signed TLS for direct HTTPS access
 * - Rate-limits login attempts and supports session revocation
 *
 * Disabled by default: the listener opens only after `proxy_bridge enable`
 * or `enabled: true` in settings.
 *
 * @module @painclown/dsh-proxy-bridge
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Side-effect import: loads the dsh-settings module augmentation that adds
// `settings` (SettingsForms) to the cordis Context type.
import '@deepseek-ai/dsh-settings'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { Remote, TypertRemoteService, type DshRemoteMethodContext } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import {
  BridgeConfig,
  DEFAULT_COOKIE_MAX_AGE_DAYS,
  DEFAULT_COOKIE_NAME,
  DEFAULT_DSH_PORT,
  DEFAULT_PORT,
  DEFAULT_TLS_DAYS,
  MIN_PASSWORD_LENGTH,
  SETTINGS_NAMESPACE,
  type BridgeConfigValue,
  type BridgeConfigView,
} from './config-fields.ts'
import { ProxyBridge, type ProxyConfig } from './proxy.ts'
import {
  loadState,
  saveState,
  setPassword,
  type BridgeState,
} from './state.ts'
import { loadOrCreateSelfSigned } from './tls.ts'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Plugin version, read from package.json at module load. Used for the config
 * card badge so it always reflects the installed version (no hardcoding).
 * Resolves one level up from this file (src/ or lib/ → package root).
 */
const PLUGIN_VERSION = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    const pkg = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

/** Plugin identifier for the DSH bundle. */
export const name = 'dsh-proxy-bridge'

/**
 * Services this plugin requires from the DSH runtime. Note: `logger` is NOT
 * listed here — it's assigned directly on the base context (`ctx.logger`),
 * so property lookup resolves it immediately without going through the
 * inject-gated service path. Only genuinely injected services (like `tools`)
 * need to be declared.
 */
export const inject = ['tools']
proxyBridgePlugin.inject = inject

/**
 * cordis only validates/passes through the loader's YAML `config:` block as
 * the plugin's second constructor argument when the plugin exposes a
 * `Config` schema (checked via plugin.Config["~standard"].validate). Without
 * this, cordis.patch.yml's `config: { enabled: true, port: 3083, ... }` is
 * silently discarded and the plugin always boots with hardcoded defaults.
 */
export const Config: typeof BridgeConfig = BridgeConfig
proxyBridgePlugin.Config = Config

/** The bridge controller: owns the proxy lifecycle and config. */
interface BridgeController {
  bridge: ProxyBridge | null
  config: BridgeConfigValue
  state: BridgeState
  start: () => Promise<void>
  stop: () => Promise<void>
  restart: () => Promise<void>
  updateConfig: (partial: Partial<BridgeConfigValue>) => Promise<void>
  status: () => { running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean }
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
export function createController(ctx: Context, initialConfig?: Partial<BridgeConfigValue>): BridgeController {
  let bridge: ProxyBridge | null = null
  let config: BridgeConfigValue = {
    enabled: false,
    port: DEFAULT_PORT,
    dshPort: DEFAULT_DSH_PORT,
    password: '',
    cookieName: DEFAULT_COOKIE_NAME,
    cookieMaxAgeDays: DEFAULT_COOKIE_MAX_AGE_DAYS,
    dshSecret: '',
    secureCookies: false,
    tlsEnabled: false,
    tlsDays: DEFAULT_TLS_DAYS,
    tlsHosts: [],
    lanCidrs: [],
    lanPasswordless: false,
    wsPaths: ['/api/remote.mux'],
    pathRewrites: [['/sidebar/api/', '/api/']],
    ...initialConfig,
  }
  let state: BridgeState = loadState()
  let disposed = false

  // Read persisted config from settings if available (overrides the YAML
  // config, so runtime changes via the proxy_bridge tool stick across restarts).
  try {
    const settings = ctx.settings
    if (settings) {
      const descriptor = settings.describe().find((d) => d.ns === SETTINGS_NAMESPACE)
      const stored = descriptor?.value as Partial<BridgeConfigValue> | undefined
      if (stored) {
        config = { ...config, ...stored }
      }
    }
  } catch {
    // Settings not available yet; use defaults.
  }

  // Sync the state's password with the config (scrypt hash).
  async function syncStatePassword(): Promise<void> {
    const password = config.password || undefined
    state = await setPassword(state, password)
    saveState(state)
  }

  async function start(): Promise<void> {
    if (disposed) return
    if (bridge?.isRunning) return

    // Ensure the state's password matches the config.
    await syncStatePassword()

    // Load TLS material if enabled.
    let tls: ProxyConfig['tls']
    if (config.tlsEnabled) {
      const hosts = config.tlsHosts.length > 0 ? config.tlsHosts : ['localhost', '127.0.0.1']
      const { material, created } = loadOrCreateSelfSigned({
        hosts,
        days: config.tlsDays,
        commonName: hosts[0],
      })
      tls = material
      if (created) {
        ctx.logger.info(`[proxy-bridge] generated self-signed TLS certificate (CN=${hosts[0]})`)
      }
    }

    const proxyConfig: ProxyConfig = {
      port: config.port,
      dshPort: config.dshPort,
      password: config.password || undefined,
      cookieName: config.cookieName,
      cookieMaxAgeDays: config.cookieMaxAgeDays,
      dshSecret: config.dshSecret || undefined,
      secureCookies: config.secureCookies || config.tlsEnabled,
      tls,
      lanCidrs: config.lanCidrs,
      lanPasswordless: config.lanPasswordless,
      wsPaths: config.wsPaths,
      pathRewrites: config.pathRewrites.map((pair) => [pair[0] ?? '', pair[1] ?? ''] as [string, string]),
      log: (level, message) => ctx.logger[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'info'](`[proxy-bridge] ${message}`),
      state,
      onStateChange: (newState: BridgeState) => {
        state = newState
        saveState(state)
      },
    }

    bridge = new ProxyBridge(proxyConfig)
    await bridge.listen()
    const proto = config.tlsEnabled ? 'https' : 'http'
    ctx.logger.info(`[proxy-bridge] listening on 0.0.0.0:${config.port} → 127.0.0.1:${config.dshPort} (${proto})`)
  }

  async function stop(): Promise<void> {
    if (bridge) {
      await bridge.close()
      bridge = null
      ctx.logger.info('[proxy-bridge] stopped')
    }
  }

  async function restart(): Promise<void> {
    await stop()
    if (config.enabled && !disposed) {
      await start()
    }
  }

  async function updateConfig(partial: Partial<BridgeConfigValue>): Promise<void> {
    const oldPort = config.port
    const oldDshPort = config.dshPort
    const oldEnabled = config.enabled
    const oldPassword = config.password
    const oldTlsEnabled = config.tlsEnabled
    const oldTlsDays = config.tlsDays
    const oldTlsHosts = config.tlsHosts
    config = { ...config, ...partial }

    // Persist to settings.
    try {
      await ctx.settings.update(SETTINGS_NAMESPACE, config)
    } catch {
      // Best effort.
    }

    // Sync state password if it changed.
    if (config.password !== oldPassword) {
      await syncStatePassword()
    }

    // Restart if the port, enabled state, or TLS config changed.
    if (
      config.port !== oldPort ||
      config.dshPort !== oldDshPort ||
      config.enabled !== oldEnabled ||
      config.tlsEnabled !== oldTlsEnabled ||
      config.tlsDays !== oldTlsDays ||
      JSON.stringify(config.tlsHosts) !== JSON.stringify(oldTlsHosts)
    ) {
      await restart()
    }
  }

  function status(): { running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean } {
    return {
      running: bridge?.isRunning ?? false,
      port: config.port,
      dshPort: config.dshPort,
      hasPassword: config.password.length > 0,
      tls: config.tlsEnabled,
    }
  }

  return { bridge, get config() { return config }, get state() { return state }, start, stop, restart, updateConfig, status }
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
export class BridgeRemoteService extends TypertRemoteService {
  private readonly controller: BridgeController

  constructor(ctx: Context, controller: BridgeController) {
    super(ctx, 'bridgeController', { namespace: 'bridge' })
    this.controller = controller
  }

  /** Current bridge status (running state, ports, protocol, auth mode). */
  status(): { running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean } {
    return this.controller.status()
  }

  /** Redacted config view for the configuration card form. */
  getConfig(): BridgeConfigView {
    const c = this.controller.config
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
      pathRewrites: c.pathRewrites.map((pair) => [pair[0] ?? '', pair[1] ?? ''] as [string, string]),
    }
  }

  /**
   * Apply a partial config update and persist it. `password` / `dshSecret`
   * are only written when a non-undefined value is supplied (empty string
   * clears). Returns the fresh status after the update.
   */
  async updateConfig(partial: Partial<BridgeConfigValue>): Promise<{ running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean }> {
    await this.controller.updateConfig(partial)
    return this.controller.status()
  }

  /** Enable the bridge (persist `enabled: true` + start the listener). */
  async enable(port?: number, dshPort?: number): Promise<{ running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean }> {
    const updates: Partial<BridgeConfigValue> = { enabled: true }
    if (port !== undefined) updates.port = port
    if (dshPort !== undefined) updates.dshPort = dshPort
    await this.controller.updateConfig(updates)
    await this.controller.start()
    return this.controller.status()
  }

  /** Disable the bridge (persist `enabled: false` + stop the listener). */
  async disable(): Promise<{ running: boolean; port: number; dshPort: number; hasPassword: boolean; tls: boolean }> {
    await this.controller.updateConfig({ enabled: false })
    await this.controller.stop()
    return this.controller.status()
  }
}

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
function applyRemoteMarker(ctor: { prototype: object }, methodName: string): void {
  const initializers: Array<() => void> = []
  const context: DshRemoteMethodContext = {
    kind: 'method',
    name: methodName,
    static: false,
    private: false,
    access: {
      has: (obj: object) => methodName in obj,
      get: (obj: object) => (obj as Record<string, unknown>)[methodName],
    },
    addInitializer: (fn) => {
      if (typeof fn === 'function') initializers.push(fn)
    },
  }
  Remote((ctor.prototype as Record<string, unknown>)[methodName], context)
  const dummy = Object.create(ctor.prototype)
  for (const init of initializers) init.call(dummy)
}

// Mark the Remote methods (equivalent to the `@Remote` decorators).
applyRemoteMarker(BridgeRemoteService, 'status')
applyRemoteMarker(BridgeRemoteService, 'getConfig')
applyRemoteMarker(BridgeRemoteService, 'updateConfig')
applyRemoteMarker(BridgeRemoteService, 'enable')
applyRemoteMarker(BridgeRemoteService, 'disable')

/**
 * The DSH plugin entry point. Registers the proxy bridge tool and manages
 * the listener lifecycle.
 */
export default function proxyBridgePlugin(ctx: Context, config?: Partial<BridgeConfigValue>): void {
  const controller = createController(ctx, config)

  // Register the host service the web configuration card calls over the Typert
  // WebSocket RPC (ctx.remote.bridge.*). The constructor self-registers with
  // the Typert Gateway, so instantiating it here is all that's needed.
  new BridgeRemoteService(ctx, controller)

  // cordis reads `inject` off the plugin function/object itself (plugin.inject),
  // not off a module-level named export, so the dependency on `tools` must be
  // attached here or ctx.tools below will throw "cannot get property without inject".

  // The management tool: lets the agent (and the config card) control the bridge.
  // dsh-tools' defineTool() expects a plain JSON-schema-style property map for
  // `parameters` and an explicit `output: { schema, render }` — not a
  // schemastery z.object() tacked on as `schema` (that's the old/wrong shape
  // and is what made ctx.tools.register() throw at construction time).
  interface ProxyBridgeArgs {
    command?: 'status' | 'enable' | 'disable' | 'restart' | 'config'
    port?: number
    dshPort?: number
    password?: string
    dshSecret?: string
    secureCookies?: boolean
    tlsEnabled?: boolean
    tlsDays?: number
    tlsHosts?: string[]
    lanCidrs?: string[]
    lanPasswordless?: boolean
    wsPaths?: string[]
    pathRewrites?: [string, string][]
  }
  interface ProxyBridgeResult {
    ok: boolean
    message: string
  }

  const tool = defineTool({
    name: 'proxy_bridge',
    description:
      [
        'Manage the DSH proxy bridge — a reverse proxy on 0.0.0.0:3083 that relays HTTP + WebSocket to the DSH web server (127.0.0.1:3080). It sits behind nginx/TLS so the GUI is reachable from LAN and the internet. Use this tool whenever the user mentions the bridge, port 3083, LAN/internet access to DSH, or WS 403/401 errors through the proxy.',
        '',
        'COMMANDS:',
        '- status (default): show whether the bridge is running, its port, upstream, protocol (http/https), and auth mode. Read-only; safe to call anytime.',
        '- enable: start the bridge listener. Optional port (default 3083). Idempotent — no-op if already running.',
        '- disable: stop the bridge listener. Idempotent — no-op if already stopped.',
        '- restart: stop then start the bridge. Use after config changes that require a listener rebind (port change, TLS toggle).',
        '- config: update bridge settings. Accepts any subset of: port, dshPort, password, dshSecret, secureCookies, tlsEnabled, tlsDays, tlsHosts, lanCidrs, lanPasswordless. Changes persist across DSH restarts. A port/tls change takes effect on next restart (call restart after).',
        '',
        'CONFIG FIELDS:',
        '- port: bridge listen port (default 3083).',
        '- dshPort: upstream DSH port (default 3080).',
        '- password: bridge login password (min 8 chars; empty string clears).',
        '- dshSecret: DSH browser-session secret for auto-injecting DSH auth cookies so the GUI is pre-authenticated through the bridge.',
        '- secureCookies: add Secure flag to session cookies (enable when behind HTTPS).',
        '- tlsEnabled: enable self-signed TLS on the bridge (default false).',
        '- tlsDays: self-signed cert validity in days (default 365).',
        '- tlsHosts: SAN hostnames for the self-signed cert (e.g. ["example.com", "192.168.1.100"]).',
        '- lanCidrs: LAN CIDRs treated as trusted (e.g. ["192.168.0.0/16"]).',
        '- lanPasswordless: allow LAN/loopback sources to skip the bridge login (default false).',
        '',
        'TYPICAL FLOWS:',
        '- "Is the bridge up?" → status',
        '- "Start/stop the bridge" → enable / disable',
        '- "Change the port to 3084" → config port:3084, then restart',
        '- "Enable TLS for example.com" → config tlsEnabled:true tlsHosts:["example.com"] secureCookies:true, then restart',
        '- "WS 403 through the proxy" → check status first; the bridge only forwards /api/remote.mux WS upgrades; verify dshSecret is set for cookie injection.',
      ].join('\n'),
    parameters: {
      command: {
        type: 'string',
        enum: ['status', 'enable', 'disable', 'restart', 'config'],
        description: 'Action to perform (default: status).',
      },
      port: {
        type: 'integer',
        description: 'Port to bind (enable/config only).',
      },
      dshPort: {
        type: 'integer',
        description: 'Upstream DSH port (enable/config only).',
      },
      password: {
        type: 'string',
        description: 'Bridge password (config only; empty string clears).',
      },
      dshSecret: {
        type: 'string',
        description: 'DSH browser-session secret for auto-injecting DSH auth cookies (config only).',
      },
      secureCookies: {
        type: 'boolean',
        description: 'Add Secure flag to session cookies (config only).',
      },
      tlsEnabled: {
        type: 'boolean',
        description: 'Enable self-signed TLS / HTTPS listener (config only).',
      },
      tlsDays: {
        type: 'integer',
        description: 'Self-signed certificate validity in days (config only).',
      },
      tlsHosts: {
        type: 'array',
        items: { type: 'string' },
        description: 'Hosts for the self-signed certificate SAN (config only).',
      },
      lanCidrs: {
        type: 'array',
        items: { type: 'string' },
        description: 'LAN CIDRs treated as trusted (config only).',
      },
      lanPasswordless: {
        type: 'boolean',
        description: 'Allow LAN/loopback sources to skip login (config only).',
      },
      wsPaths: {
        type: 'array',
        items: { type: 'string' },
        description: 'WebSocket upgrade path whitelist (config only; empty = allow all). Default: ["/api/remote.mux"].',
      },
      pathRewrites: {
        type: 'array',
        items: { type: 'array', items: { type: 'string' } },
        description: 'Path prefix rewrites [from, to] (config only). Default: [["/sidebar/api/", "/api/"]].',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          message: { type: 'string' },
        },
      },
      render(_args, value: ProxyBridgeResult) {
        return [{ type: 'text', text: value.message }]
      },
    },
    async execute(args: ProxyBridgeArgs): Promise<ProxyBridgeResult> {
      const command = args.command ?? 'status'
      const { port, dshPort, password, dshSecret, secureCookies, tlsEnabled, tlsDays, tlsHosts, lanCidrs, lanPasswordless, wsPaths, pathRewrites } = args

      switch (command) {
        case 'status': {
          const s = controller.status()
          const proto = s.tls ? 'https' : 'http'
          return {
            ok: true,
            message: s.running
              ? `Bridge running on 0.0.0.0:${s.port} → 127.0.0.1:${s.dshPort} (${proto})${s.hasPassword ? ' (password protected)' : ''}`
              : `Bridge stopped (config: port=${s.port}, dshPort=${s.dshPort}, tls=${s.tls})`,
          }
        }
        case 'enable': {
          const updates: Partial<BridgeConfigValue> = { enabled: true }
          if (port !== undefined) updates.port = port
          if (dshPort !== undefined) updates.dshPort = dshPort
          await controller.updateConfig(updates)
          await controller.start()
          const s = controller.status()
          const proto = s.tls ? 'https' : 'http'
          return { ok: true, message: `Bridge enabled on 0.0.0.0:${s.port} → 127.0.0.1:${s.dshPort} (${proto})` }
        }
        case 'disable': {
          await controller.updateConfig({ enabled: false })
          await controller.stop()
          return { ok: true, message: 'Bridge disabled and stopped.' }
        }
        case 'restart': {
          await controller.restart()
          const s = controller.status()
          return { ok: true, message: s.running ? `Bridge restarted on port ${s.port}.` : 'Bridge is stopped.' }
        }
        case 'config': {
          const updates: Partial<BridgeConfigValue> = {}
          if (port !== undefined) updates.port = port
          if (dshPort !== undefined) updates.dshPort = dshPort
          if (password !== undefined) {
            if (password.length > 0 && password.length < MIN_PASSWORD_LENGTH) {
              return { ok: false, message: `Password must be at least ${MIN_PASSWORD_LENGTH} characters.` }
            }
            updates.password = password
          }
          if (dshSecret !== undefined) updates.dshSecret = dshSecret
          if (secureCookies !== undefined) updates.secureCookies = secureCookies
          if (tlsEnabled !== undefined) updates.tlsEnabled = tlsEnabled
          if (tlsDays !== undefined) updates.tlsDays = tlsDays
          if (tlsHosts !== undefined) updates.tlsHosts = tlsHosts
          if (lanCidrs !== undefined) updates.lanCidrs = lanCidrs
          if (lanPasswordless !== undefined) updates.lanPasswordless = lanPasswordless
          if (wsPaths !== undefined) updates.wsPaths = wsPaths
          if (pathRewrites !== undefined) updates.pathRewrites = pathRewrites
          await controller.updateConfig(updates)
          const s = controller.status()
          const proto = s.tls ? 'https' : 'http'
          return { ok: true, message: `Config updated. Bridge ${s.running ? 'running' : 'stopped'} on port ${s.port} (${proto}).` }
        }
        default:
          return { ok: false, message: `Unknown command: ${command}` }
      }
    },
  })

  ctx.tools.register(tool)

  // Sync the bridge with the config on boot.
  ctx.fiber.effect(() => {
    if (controller.config.enabled) {
      void controller.start()
    }
    return async () => {
      await controller.stop()
    }
  }, 'dsh-proxy-bridge: listener lifecycle')
}
