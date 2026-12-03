import "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";
import http from "node:http";
import net from "node:net";
import { Context, Service } from "@deepseek-ai/cordis";
//#region node_modules/.pnpm/@deepseek-ai+dsh-brand@0.2.0-rc.2_@deepseek-ai+cordis@4.0.4/node_modules/@deepseek-ai/dsh-brand/lib/types/index.d.ts
/**
 * Duplicate-install-safe nominal primitive helpers.
 *
 * A brand makes structurally identical strings or numbers non-interchangeable
 * at the type level: a `SessionId` cannot be passed where a `ToolCallId` is
 * expected, and an event sequence cannot be passed as a log offset. Comparison,
 * logging, and serialization retain the underlying primitive behavior.
 *
 * This package owns no concrete domain value and keeps no runtime identity or mutable
 * state, so independently installed copies produce interchangeable values.
 *
 * @module @deepseek-ai/dsh-brand
 */
declare const BRAND: unique symbol;
/** A string carrying a compile-time-only brand `B`. */
type Branded<B extends string> = string & {
  readonly [BRAND]: B;
};
//#endregion
//#region node_modules/.pnpm/@deepseek-ai+dsh-typert-protocol@0.2.0-rc.2_@deepseek-ai+cordis@4.0.4/node_modules/@deepseek-ai/dsh-typert-protocol/lib/types/owned-value.d.ts
/** Generic invocation-owned values returned by synchronous Client Context resolvers. */
/** Shared identity across independently bundled Context providers and Gateway. */
declare const TYPERT_OWNED_VALUE: unique symbol;
/** A borrowed payload paired with the invocation owner's idempotent cleanup. */
interface TypertOwnedValue<Value> extends Disposable {
  readonly [TYPERT_OWNED_VALUE]: true;
  readonly value: Value;
}
//#endregion
//#region node_modules/.pnpm/@deepseek-ai+dsh-typert-protocol@0.2.0-rc.2_@deepseek-ai+cordis@4.0.4/node_modules/@deepseek-ai/dsh-typert-protocol/lib/types/types.d.ts
declare const LOOKUP_HOST: unique symbol;
declare const LOOKUP_WIRE: unique symbol;
declare const CONTEXT_WIRE: unique symbol;
/** Type-level association between a Host object and its wire identity. */
interface TypertLookup<Host, Wire> {
  readonly [LOOKUP_HOST]: Host;
  readonly [LOOKUP_WIRE]: Wire;
}
/** Extract the Host object associated with one lookup declaration. */
type TypertLookupHost<Lookup> = Lookup extends TypertLookup<infer Host, infer _Wire> ? Host : never;
/** Extract the wire identity associated with one lookup declaration. */
type TypertLookupWire<Lookup> = Lookup extends TypertLookup<infer _Host, infer Wire> ? Wire : never;
/** Type-level association between a scoped Context kind and its wire identity. */
interface TypertContext<Wire> {
  readonly [CONTEXT_WIRE]: Wire;
}
/** Extract the wire identity associated with one scoped Context declaration. */
type TypertContextWire<ContextType> = ContextType extends TypertContext<infer Wire> ? Wire : never;
/** Merge-extensible Host object lookup declarations. */
interface TypertLookupMap {}
/** Merge-extensible scoped Context declarations. */
interface TypertContextMap {}
/** Awaitable disposer returned by Cordis-owned Typert registrations. */
type TypertDisposer = () => Promise<void>;
type StringKeyOf<Value> = Extract<keyof Value, string>;
/** Minimal runtime-schema capability carried by strict generated codecs. */
interface TypertSchema<Output = unknown> {
  /**
   * Parse and validate one boundary value.
   * @param value - untrusted boundary value.
   * @returns the validated value.
   */
  parse(value: unknown): Output;
}
/** Codec attached to one invocation parameter or result. */
type TypertCodec = {
  readonly mode: 'strict';
  readonly typeSymbol: string;
  /** Materialize and return the process-realm schema on first boundary use. */
  readonly create: () => TypertSchema;
  /**
   * Decode a unary result whose fields require type-specific handling.
   * @param value - result reconstructed by the RPC carrier.
   * @returns the validated result, retaining native byte views.
   */
  readonly decode?: (value: unknown) => unknown;
  /**
   * Project typed binary fields into RPC result attachments.
   * @param value - native unary result.
   * @param writeBytes - records a byte view at its result-relative path and returns its JSON placeholder.
   * @returns JSON metadata with untouched JSON subtrees retained.
   */
  readonly encode?: (value: unknown, writeBytes: (bytes: Uint8Array, path: readonly (string | number)[]) => null) => unknown;
} | {
  readonly mode: 'src-json';
};
/** One ordered business parameter in a Remote invocation. */
interface InvocationParameterDescriptor {
  /** Source-level parameter name. */
  readonly name: string;
  /** Required key in the wire `args` object. */
  readonly wire: string;
  /** Whether the value is JSON or requires a registered Host lookup. */
  readonly source: 'json' | 'lookup';
  /** Lookup key when `source` is `lookup`. */
  readonly lookup?: string;
  /** Boundary codec for the wire representation. */
  readonly codec: TypertCodec;
  /** Missing wire fields decode to `undefined` only for an explicitly declared `T | undefined`. */
  readonly acceptsUndefined?: true;
}
/** Source position retained for diagnostics from generated definitions. */
interface InvocationSourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}
/** Carrier-independent description of one exported method invocation. */
interface InvocationDescriptor {
  /** Globally stable generated identity. */
  readonly id: string;
  /** Cordis service key owning the method. */
  readonly service: string;
  /** Wire namespace, defaulting to the service key. */
  readonly namespace: string;
  /** Public instance method name. */
  readonly method: string;
  /** Service member invoked when the exported method name is an alias. */
  readonly implementation?: string;
  /** Absent for unary calls; stream calls deliver every yielded item as the Host produced it. */
  readonly mode?: 'stream';
  /** Receiver selection mode. */
  readonly invocation: {
    readonly kind: 'direct';
  } | {
    readonly kind: 'context';
    readonly context: string;
    readonly wire: string;
    readonly codec: TypertCodec;
  };
  /** Optional consuming-Context projection for one direct lookup parameter. */
  readonly scope?: {
    /** Context kind whose Client adapter supplies the identity. */
    readonly context: string;
    /** Lookup parameter wire field replaced by the Context identity. */
    readonly wire: string;
  };
  /** Ordered business parameters. */
  readonly parameters: readonly InvocationParameterDescriptor[];
  /**
   * Client-to-Host items of the same logical stream, generated from the `In`
   * type argument of the method's `RemoteStream<Out, In>` return type; absent
   * when `In` is `never`. The method reads the items through
   * `RemoteInvocation.uplink()`, so nothing enters the parameter list.
   */
  readonly uplink?: {
    /** Codec validating every uplink item before `uplink()` delivers it. */
    readonly codec: TypertCodec;
  };
  /** Transport cancellation injected after business parameters instead of entering wire args. */
  readonly cancellation?: {
    /** Reserved final Host method parameter. */
    readonly parameter: 'signal';
  };
  /** Codec for the unary result or each yielded stream item. */
  readonly result: TypertCodec;
  /** Source declaration used only for diagnostics. */
  readonly sourceLocation?: InvocationSourceLocation;
}
/**
 * Opaque identity of one Peer: a party admitted to this Host by the connection
 * layer. "Peer" is a connection-layer word; the browser application keeps the
 * word "Client".
 */
type PeerId = Branded<'PeerId'>;
/**
 * One Peer's session on this Host. Connection owns it: `ctx` is the Cordis
 * scope that owns connection-lifetime registrations and is disposed with the
 * Peer. Who the Peer is and what it may do are not recorded here.
 */
interface PeerScope {
  readonly id: PeerId;
  readonly ctx: Context;
  /**
   * Tear down every registration made through `ctx`.
   * @returns settles once the scope has quiesced; racing calls share one completion.
   */
  dispose(): Promise<void>;
}
/**
 * The context of one Remote call, reachable inside the receiving method as
 * `this.ctx.invocation`. The Gateway derives the receiver from a Context that
 * carries it, so no parameter is injected and nothing crosses the wire.
 */
interface RemoteInvocation {
  readonly request: {
    readonly namespace: string;
    readonly method: string;
    readonly args: Readonly<Record<string, unknown>>;
  };
  /** Cordis service key of the receiving Service. */
  readonly service: string;
  /** Peer the call speaks for; an in-process carrier speaks for the operator. */
  readonly peer: PeerScope;
  /** Carrier cancellation: Client cancel, socket close, or an uplink failure. */
  readonly signal: AbortSignal;
  /**
   * The Client's uplink items for this call. Available once; a second call
   * throws. With an uplink codec on the descriptor every item is decoded to
   * `In`; without one items arrive as `unknown` after a JSON-safety check.
   * Iteration ends when the Client ends its uplink; when the method finishes
   * its downlink the Gateway calls the iterator's `return()` and unread items
   * are dropped. `In` is the caller's assertion: the runtime decodes by the
   * descriptor and does not cross-check it.
   * @template In - item type the caller reads; the descriptor codec decides what arrives.
   * @returns the single-consumer uplink iterable.
   */
  uplink<In = unknown>(): AsyncIterable<In>;
}
/** Generated Host contract selected explicitly by a Client assembly. */
interface TypertRemoteContribution {
  /** npm package that owns the Remote methods. */
  readonly package: string;
  /** Consumer-side invocation descriptors generated from that package. */
  readonly descriptors: readonly InvocationDescriptor[];
}
/**
 * Resolve one validated wire identity, synchronously or asynchronously.
 * @param id - validated wire identity.
 * @returns the Host object, or `undefined` when unavailable.
 */
type TypertLookupResolver<Host = unknown, Wire = unknown> = (id: Wire) => Host | undefined | Promise<Host | undefined>;
/** Runtime provider for one declared Host object lookup. */
interface TypertLookupProvider<Host = unknown, Wire = unknown> {
  /** Source parameter name recognized by the SRC weak parser. */
  readonly parameter: string;
  /** Wire field replacing the Host object parameter. */
  readonly wire: string;
  /** Canonical Host type symbol used by strict generation. */
  readonly hostTypeSymbol: string;
  /** Canonical wire type symbol used by strict generation. */
  readonly wireTypeSymbol: string;
  /**
   * Resolve a wire identity through the provider's default policy.
   * @param id - validated wire identity.
   * @returns the object, `undefined` when unavailable, or either asynchronously.
   */
  resolve(id: Wire): Host | undefined | Promise<Host | undefined>;
}
/** Stable wire declaration retained after a lookup provider unloads. */
interface TypertLookupDefinition {
  /** Merge-declared lookup key. */
  readonly key: string;
  /** Source parameter name recognized by the SRC weak parser. */
  readonly parameter: string;
  /** Wire field replacing the Host object parameter. */
  readonly wire: string;
  /** Canonical Host type symbol used by strict generation. */
  readonly hostTypeSymbol: string;
  /** Canonical wire type symbol used by strict generation. */
  readonly wireTypeSymbol: string;
}
/** Host wire-to-Context resolver plus the declaration used by strict Remote methods. */
interface TypertHostContextAdapter<Wire = unknown> {
  /** Wire field carrying the Context identity. */
  readonly wire: string;
  /** Canonical wire type symbol used by strict generation. */
  readonly wireTypeSymbol: string;
  /**
   * Resolve a validated wire identity to a live Host Context.
   * @param id - validated wire identity.
   * @returns the Context, or `undefined` when it is unavailable.
   */
  resolve(id: Wire): Context | undefined | Promise<Context | undefined>;
}
/** Composition-owned resolver replacing one Host Context adapter's default lookup policy. */
type TypertHostContextResolver<Wire = unknown> = (id: Wire) => Context | undefined | Promise<Context | undefined>;
/** Client-side bidirectional Context adapter. */
interface TypertClientContextAdapter<Wire = unknown> {
  /**
   * Read the identity represented by a live Client Context.
   * @param ctx - Client Context inspected by a scoped Remote caller.
   * @returns the wire identity, or `undefined` for another Context kind.
   */
  identity(ctx: Context): Wire | undefined;
  /**
   * Resolve a validated identity synchronously for one Client invocation.
   * @param id - validated wire identity.
   * @returns a borrowed or invocation-owned Client Context, or undefined when unavailable.
   */
  resolve(id: Wire): Context | TypertOwnedValue<Context> | undefined;
}
/** Notification emitted after a Typert runtime registry changes. */
interface TypertRegistryChange {
  readonly kind: 'local' | 'remote' | 'lookup' | 'host-context' | 'client-context';
  readonly key: string;
}
/** Listener for one Typert runtime registry. */
type TypertRegistryListener = (change: TypertRegistryChange) => void;
/** Current-environment invocation definitions. */
interface TypertLocalRegistry {
  /**
   * Look up one invocation by `<namespace>/<method>`.
   * @param endpoint - canonical endpoint.
   * @returns the live descriptor, or `undefined` when absent.
   */
  get(endpoint: string): InvocationDescriptor | undefined;
  /**
   * Report whether a strict definition has existed during this Typert Service lifetime.
   * @param endpoint - canonical endpoint.
   * @returns `true` after the endpoint has been registered at least once, even if withdrawn.
   */
  hasSeen(endpoint: string): boolean;
  /** @returns a registration-order snapshot of local descriptors. */
  list(): readonly InvocationDescriptor[];
  /**
   * Observe later local-definition changes.
   * @param listener - synchronous contained observer.
   * @returns disposer for this subscription.
   */
  subscribe(listener: TypertRegistryListener): TypertDisposer;
}
/** Consumer-selected Remote contribution registry. */
interface TypertRemoteRegistry {
  /**
   * Register one generated contribution for the calling Cordis fiber.
   * @param contribution - generated Remote descriptors.
   * @returns disposer withdrawing the exact contribution.
   */
  register(contribution: TypertRemoteContribution): TypertDisposer;
  /**
   * Look up one Remote descriptor by endpoint.
   * @param endpoint - canonical endpoint.
   * @returns the descriptor, or `undefined` when unmounted.
   */
  get(endpoint: string): InvocationDescriptor | undefined;
  /** @returns a registration-order snapshot of Remote descriptors. */
  list(): readonly InvocationDescriptor[];
  /**
   * Observe later Remote contribution changes.
   * @param listener - synchronous contained observer.
   * @returns disposer for this subscription.
   */
  subscribe(listener: TypertRegistryListener): TypertDisposer;
}
/** Runtime registry for Host object lookup providers. */
interface TypertLookupRegistry {
  /**
   * Register one provider under its merge-declared key.
   * @param key - lookup key.
   * @param provider - owning package's live resolver.
   * @returns disposer withdrawing the exact provider.
   */
  register<K extends StringKeyOf<TypertLookupMap>>(key: K, provider: TypertLookupProvider<TypertLookupHost<TypertLookupMap[K]>, TypertLookupWire<TypertLookupMap[K]>>): TypertDisposer;
  /**
   * Replace one provider's default resolution policy while this contribution is active.
   * Configuration may precede provider registration; without a live provider, `get()` remains unavailable.
   * @param key - lookup key whose wire declaration remains provider-owned.
   * @param resolver - composition-owned resolver used by every lookup of this key.
   * @returns disposer restoring the provider's default resolver.
   */
  configure<K extends StringKeyOf<TypertLookupMap>>(key: K, resolver: TypertLookupResolver<TypertLookupHost<TypertLookupMap[K]>, TypertLookupWire<TypertLookupMap[K]>>): TypertDisposer;
  /**
   * Look up one provider by runtime key.
   * @param key - descriptor lookup key.
   * @returns the live provider, or `undefined` when absent.
   */
  get(key: string): TypertLookupProvider | undefined;
  /** @returns lookup declarations observed during this Typert Service lifetime. */
  definitions(): readonly TypertLookupDefinition[];
  /** @returns a snapshot of registered provider keys. */
  keys(): readonly string[];
  /**
   * Observe later lookup changes.
   * @param listener - synchronous contained observer.
   * @returns disposer for this subscription.
   */
  subscribe(listener: TypertRegistryListener): TypertDisposer;
}
/** Runtime registry for the Host and Client adapters of each Context kind. */
interface TypertContextRegistry {
  /**
   * Register a Host Context adapter.
   * @param key - merge-declared Context key.
   * @param adapter - owning package's Host resolver and wire declaration.
   * @returns disposer withdrawing the exact adapter.
   */
  registerHost<K extends StringKeyOf<TypertContextMap>>(key: K, adapter: TypertHostContextAdapter<TypertContextWire<TypertContextMap[K]>>): TypertDisposer;
  /**
   * Override one Host Context key's resolution policy for the calling fiber.
   * Configuration may precede provider registration and restores the provider's default resolver on disposal.
   * @param key - merge-declared Context key.
   * @param resolver - composition-owned resolver used by every Host Context lookup of this key.
   * @returns disposer restoring the provider's default resolver.
   */
  configureHost<K extends StringKeyOf<TypertContextMap>>(key: K, resolver: TypertHostContextResolver<TypertContextWire<TypertContextMap[K]>>): TypertDisposer;
  /**
   * Register a Client Context adapter.
   * @param key - merge-declared Context key.
   * @param adapter - owning package's bidirectional Client projection.
   * @returns disposer withdrawing the exact adapter.
   */
  registerClient<K extends StringKeyOf<TypertContextMap>>(key: K, adapter: TypertClientContextAdapter<TypertContextWire<TypertContextMap[K]>>): TypertDisposer;
  /**
   * Look up a Host Context adapter.
   * @param key - descriptor Context key.
   * @returns the adapter, or `undefined` when absent.
   */
  getHost(key: string): TypertHostContextAdapter | undefined;
  /**
   * Look up a Client Context adapter.
   * @param key - descriptor Context key.
   * @returns the adapter, or `undefined` when absent.
   */
  getClient(key: string): TypertClientContextAdapter | undefined;
  /**
   * Observe later Context adapter changes.
   * @param listener - synchronous contained observer.
   * @returns disposer for this subscription.
   */
  subscribe(listener: TypertRegistryListener): TypertDisposer;
}
/** Minimal Typert runtime consumed through dependency inversion. */
interface TypertRegistryContract {
  readonly local: TypertLocalRegistry;
  readonly remotes: TypertRemoteRegistry;
  readonly lookups: TypertLookupRegistry;
  readonly contexts: TypertContextRegistry;
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    typert: TypertRegistryContract;
    /**
     * The Remote call this Context was derived for, or `undefined` on a
     * Context no Remote call derived. A Service method reads it as
     * `this.ctx.invocation`.
     */
    readonly invocation: RemoteInvocation | undefined;
  }
}
//#endregion
//#region node_modules/.pnpm/@deepseek-ai+dsh-typert-protocol@0.2.0-rc.2_@deepseek-ai+cordis@4.0.4/node_modules/@deepseek-ai/dsh-typert-protocol/lib/types/index.d.ts
/** Options for an explicit Service-to-Gateway binding. */
interface TypertGatewayBindingOptions {
  /** Wire namespace; defaults to the Cordis service key. */
  readonly namespace?: string;
}
/** Visible declaration that one Service participates in Typert Gateway export. */
interface TypertGatewayBinding<Service extends object = object> {
  readonly service: Service;
  readonly serviceKey: string;
  readonly namespace: string;
}
/** Cordis Service base that exposes its registered name through Typert Gateway. */
declare abstract class TypertRemoteService<out T = never> extends Service<T> {
  /** Visible binding consumed by the Gateway's source-mode discovery. */
  readonly typertRemote: TypertGatewayBinding<this>;
  /**
   * Register the Service and bind the same key to Typert Gateway.
   * @param ctx - owning Cordis Context.
   * @param serviceKey - exact Cordis service key and default wire namespace.
   * @param options - optional distinct wire namespace.
   */
  protected constructor(ctx: Context, serviceKey: string, options?: TypertGatewayBindingOptions);
}
//#endregion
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
declare const Config: z<Schemastery.ObjectS<NoInfer<{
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