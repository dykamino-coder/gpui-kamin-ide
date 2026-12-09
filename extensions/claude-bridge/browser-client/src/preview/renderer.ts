// Module Federation remote rendering with host-owned hot updates. React and the
// federation runtime are injected: the embedding page supplies its own React 19
// singleton, so remotes share it, and this package has no runtime dependencies.
// Remotes are trusted same-context code; this boundary contains rendering
// failures, not authority.
import { captureRuntime, shareRefresh, connectHot, supportsHot, type RefreshRuntime, type RemoteRequire } from './hot'
import { prepareEntry } from './entry'
import { hostAddresses, type HostAddresses, type HostBase } from '../address'
import type { PreviewDescriptor } from '../types'

/* eslint-disable @typescript-eslint/no-explicit-any -- React is injected structurally */
export interface PreviewReact {
  /** The `react` module namespace. */
  React: { createElement(type: any, props?: any, ...children: any[]): any; Component: new (props: any) => any }
  ReactDOM: object
  /** `react-dom/client`. */
  ReactClient: { createRoot(element: HTMLElement): { render(node: unknown): void; unmount(): void } }
  JSXRuntime: object
  JSXDevRuntime: object
  /** `react-refresh/runtime`, injected into the global hook before ReactDOM loads. */
  Refresh: RefreshRuntime
  /** Exact React version every remote must share. */
  version: string
}
/** `init`, `registerRemotes` and `loadRemote` from `@module-federation/enhanced/runtime`. */
export interface FederationRuntime {
  init(options: any): unknown
  registerRemotes(remotes: { name: string; entry: string; type: 'global' | 'module' }[], options: { force: boolean }): void
  loadRemote<T>(id: string): Promise<T | null>
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface MountedPreview { update?(props: Record<string, unknown>): void; unmount(): void; hot?: boolean }
export type RenderRemote = (element: HTMLElement, descriptor: PreviewDescriptor, build: string,
  failed: (error: Error) => void, applied: () => void, invalidated: () => void) => Promise<MountedPreview>
type RemoteModule = {
  default?: unknown
  mount?(element: HTMLElement, props: Record<string, unknown>): MountedPreview | (() => void) | Promise<MountedPreview | (() => void)>
}

// MF force registration evicts its container cache, but classic webpack keeps
// replayable chunk factories on window. Retire only chunk globals introduced by
// this remote, so a rebuilt entry cannot replay the previous exposed module.
const isChunkGlobal = (key: string) => /^(webpack|rspack)Chunk/.test(key)

export interface PreviewRendererOptions {
  react: PreviewReact
  federation: FederationRuntime
  hostName?: string
  /**
   * Where the host's `/preview/remotes/<name>/…` paths are published. Remote
   * files load from `<base.http>/preview/remotes/<name>/…`, the HMR socket opens
   * at `<base.ws>/preview/remotes/<name>/ws`. Default: the root of the page origin.
   */
  base?: HostBase
}

// With `publicPath: 'auto'` the remote derives chunk, asset and hot-update
// addresses from its entry address, which is already under the base. A remote
// that names the host path itself (`publicPath: '/preview/remotes/<name>/'`)
// would leave the base, so its public path goes through the same addresses.
function relocate(require: RemoteRequire, root: string, addresses: HostAddresses): void {
  const base = addresses.http(root).href
  const map = (value: unknown): unknown => {
    if (typeof value !== 'string') return value
    let url: URL
    try { url = new URL(value, location.href) } catch { return value }
    if (url.href.startsWith(base) || url.origin !== location.origin || !url.pathname.startsWith(root)) return value
    return addresses.http(url.pathname + url.search).href
  }
  let current = map(require.p)
  Object.defineProperty(require, 'p', { configurable: true, enumerable: true,
    get: () => current, set(value: unknown) { current = map(value) } })
}

/** Initialise the federation host once per page and return the remote renderer. */
export function createPreviewRenderer(options: PreviewRendererOptions): RenderRemote {
  const { React, ReactDOM, ReactClient, JSXRuntime, JSXDevRuntime, Refresh, version } = options.react
  const { init, registerRemotes, loadRemote } = options.federation
  let addresses: HostAddresses | undefined
  const remoteRoot = (name: string) => `/preview/remotes/${name}/`
  const adopt = (context: { runtimes: RemoteRequire[]; cleanups: (() => void)[] }, name: string, require: RemoteRequire) => {
    if (context.runtimes.includes(require)) return
    context.runtimes.push(require)
    if (options.base && addresses) relocate(require, remoteRoot(name), addresses)
    context.cleanups.push(shareRefresh(require, name, Refresh))
  }
  // The chunk globals the current load of each remote installed. They go
  // with that load's unmount, or with the next load of the same name.
  const chunkGlobals = new Map<string, Map<string, unknown>>()
  const retire = (name: string, installed: Map<string, unknown>) => {
    if (chunkGlobals.get(name) !== installed) return
    chunkGlobals.delete(name)
    const globals = globalThis as unknown as Record<string, unknown>
    for (const [key, value] of installed) if (globals[key] === value) delete globals[key]
  }
  const pending = new Map<string, { before: Set<string>; runtimes: RemoteRequire[]; cleanups: (() => void)[] }>()
  const shared = (lib: object) => ({ version, lib: () => lib,
    shareConfig: { singleton: true, requiredVersion: version, strictVersion: true } })
  init({ name: options.hostName ?? 'kamin_bridge_preview_host', remotes: [], plugins: [{ name: 'kamin-preview-refresh',
    afterLoadEntry({ remoteInfo }: { remoteInfo: { name: string } }) {
      const context = pending.get(remoteInfo.name)
      if (!context) return
      const globals = globalThis as unknown as Record<string, unknown>
      for (const key of Object.keys(globals)) {
        if (context.before.has(key) || !isChunkGlobal(key)) continue
        captureRuntime(globals[key], require => adopt(context, remoteInfo.name, require))
      }
    },
  }], shared: {
    react: shared(React), 'react-dom': shared(ReactDOM),
    'react-dom/client': shared(ReactClient), 'react/jsx-runtime': shared(JSXRuntime),
    'react/jsx-dev-runtime': shared(JSXDevRuntime),
  } })

  class PreviewBoundary extends React.Component {
    declare props: { children: unknown; failed(error: Error): void }
    state: { error?: Error } = {}
    static getDerivedStateFromError(error: Error) { return { error } }
    componentDidCatch(error: Error) { this.props.failed(error) }
    render() { return this.state.error ? null : this.props.children }
  }

  return async function renderRemote(element, descriptor, build, failed, applied, invalidated) {
    addresses ??= hostAddresses(options.base)
    const hostRoot = remoteRoot(descriptor.name)
    const hosted = new URL(descriptor.entry, location.origin)
    if (hosted.origin !== location.origin || !hosted.pathname.startsWith(hostRoot)) {
      throw new Error('Remote entry must use the authenticated workspace proxy')
    }
    const entry = addresses.http(hosted.pathname + hosted.search)
    entry.searchParams.set('build', build)
    entry.searchParams.set('revision', String(descriptor.revision))
    const globals = globalThis as unknown as Record<string, unknown>
    const previous = chunkGlobals.get(descriptor.name)
    if (previous) retire(descriptor.name, previous)
    const before = new Set(Object.keys(globals))
    const context = { before, runtimes: [] as RemoteRequire[], cleanups: [] as (() => void)[] }
    const cleanup = () => context.cleanups.splice(0).reverse().forEach(dispose => dispose())
    const response = await fetch(entry, { credentials: 'same-origin', cache: 'no-store' })
    if (!response.ok) throw new Error('Preview dev server is unavailable')
    context.cleanups.push(prepareEntry(await response.text(), globals, require => adopt(context, descriptor.name, require)))
    pending.set(descriptor.name, context)
    registerRemotes([{ name: descriptor.name, entry: entry.href, type: descriptor.type }], { force: true })
    let module: RemoteModule | null = null
    let failure: { error: unknown } | undefined
    try { module = await loadRemote<RemoteModule>(`${descriptor.name}/${descriptor.exposedModule.slice(2)}`) }
    catch (error) { failure = { error } }
    finally { pending.delete(descriptor.name) }
    const installed = new Map(Object.keys(globals)
      .filter(key => !before.has(key) && isChunkGlobal(key) && Array.isArray(globals[key]))
      .map(key => [key, globals[key]]))
    chunkGlobals.set(descriptor.name, installed)
    // Runs first on unmount or failure (cleanups run in reverse).
    context.cleanups.push(() => retire(descriptor.name, installed))
    if (failure) { cleanup(); throw failure.error }
    const managed = (mounted: MountedPreview): MountedPreview => ({ update: mounted.update?.bind(mounted), hot: context.runtimes.some(supportsHot),
      unmount() { cleanup(); mounted.unmount() } })
    try {
      for (const require of context.runtimes) context.cleanups.push(connectHot(require, addresses!.ws(hostRoot + 'ws'), applied, invalidated))
      if (!module) throw new Error('The remote did not expose a module')
      if (typeof module.mount === 'function') {
        const mounted = await module.mount(element, descriptor.props)
        if (typeof mounted === 'function') return managed({ unmount: mounted })
        if (!mounted || typeof mounted.unmount !== 'function') throw new Error('mount() must return cleanup or { unmount(), update?() }')
        return managed(mounted)
      }
      if (!module.default) throw new Error('Expose a default React component or mount(element, props)')
      const root = ReactClient.createRoot(element)
      const component = module.default
      const render = (props: Record<string, unknown>) => root.render(React.createElement(PreviewBoundary, { failed,
        children: React.createElement(component, props) }))
      render(descriptor.props)
      return managed({ update: render, unmount: () => root.unmount() })
    } catch (error) {
      cleanup()
      throw error
    }
  }
}
