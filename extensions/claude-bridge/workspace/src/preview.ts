// Trusted Module Federation remote descriptor; retained by the host with zero pages.
import { createHash } from 'node:crypto'
import { request } from 'node:http'
import { isRecord } from '@kamin/bridge-contracts/is-record'

export interface PreviewDescriptor {
  name: string
  entry: string
  exposedModule: string
  props: Record<string, unknown>
  type: 'global' | 'module'
  revision: number
}
export interface PreviewMount { name?: unknown; entry?: unknown; exposedModule?: unknown; props?: unknown; type?: unknown }
/** What a browser needs to render the preview: the descriptor and the current entry fingerprint. */
export interface PreviewSnapshot { descriptor: PreviewDescriptor | null; build: string | null; available: boolean }

type PreviewChange = 'remount' | 'props'

export class WorkspacePreview {
  private descriptor: PreviewDescriptor | null = null
  private upstream?: URL
  private revision = 0
  private forbidden: number[] = []
  private listeners = new Set<() => void>()
  private changes = new Set<(change: PreviewChange) => void>()

  /** Fires on mount, remount and unmount; open preview sockets belong to the previous remote. */
  onRemount(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }
  /** Fires on every descriptor change, including props updates. */
  onChange(listener: (change: PreviewChange) => void): () => void { this.changes.add(listener); return () => { this.changes.delete(listener) } }
  private changed(change: PreviewChange): void { for (const listener of [...this.changes]) listener(change) }

  blockPorts(ports: number[]): void { this.forbidden = [...new Set([...this.forbidden, ...ports])] }

  mount(input: PreviewMount): PreviewDescriptor {
    if (typeof input.name !== 'string' || !/^[A-Za-z][\w-]{0,63}$/.test(input.name)) throw new Error('Invalid federation remote name')
    if (typeof input.entry !== 'string') throw new Error('Expected a container-local remote entry URL')
    const url = new URL(input.entry)
    const port = Number(url.port || 80)
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash || port < 1024 || port > 65535 || this.forbidden.includes(port)) {
      throw new Error('Remote entry must be HTTP on a container-local dev port, separate from workspace services')
    }
    if (typeof input.exposedModule !== 'string' || !/^\.\/[\w./-]+$/.test(input.exposedModule) || input.exposedModule.includes('..')) {
      throw new Error('Expected an exposed module such as ./Panel')
    }
    if (input.type !== undefined && !['global', 'module'].includes(String(input.type))) throw new Error('Invalid remote entry type')
    const props = this.props(input.props ?? {})
    // publicPath:auto uses the proxied folder of the entry. When the dev
    // server serves this prefix already, it is not added a second time.
    url.hostname = '127.0.0.1'
    this.upstream = url
    const base = `/preview/remotes/${input.name}`
    this.descriptor = { name: input.name, entry: url.pathname.startsWith(base + '/') ? url.pathname : base + url.pathname,
      exposedModule: input.exposedModule, props, type: input.type === 'module' ? 'module' : 'global', revision: ++this.revision }
    for (const listener of this.listeners) listener()
    this.changed('remount')
    return this.copy()!
  }

  update(props: unknown): PreviewDescriptor {
    if (!this.descriptor) throw new Error('No remote is mounted')
    this.descriptor = { ...this.descriptor, props: this.props(props) }
    this.changed('props')
    return this.copy()!
  }

  unmount(): void {
    this.descriptor = null
    this.upstream = undefined
    for (const listener of this.listeners) listener()
    this.changed('remount')
  }
  copy(): PreviewDescriptor | null { return this.descriptor ? structuredClone(this.descriptor) : null }

  private props(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) throw new Error('Expected a JSON props object')
    const json = JSON.stringify(value)
    if (Buffer.byteLength(json) > 64 * 1024) throw new Error('Preview props exceed 64 KiB')
    return JSON.parse(json) as Record<string, unknown>
  }

  target(url: string, transport: 'http' | 'websocket' = 'http'): { port: number; path: string } | undefined {
    if (!this.descriptor || !this.upstream || !url.startsWith(`/preview/remotes/${this.descriptor.name}/`)) return undefined
    const path = url.slice(`/preview/remotes/${this.descriptor.name}`.length)
    if (!path.startsWith('/') || path.startsWith('//') || /[\\\x00-\x1f\x7f]/.test(path)) return undefined
    // What the tool expects: HTTP assets are relative to the entry
    // (publicPath:auto), but the HMR server listens on the full
    // /preview/remotes/<name>/ws, so it is not replaced with /ws. An HTTP
    // entry with the prefix in it keeps the same upstream base.
    const prefixed = this.upstream.pathname.startsWith(`/preview/remotes/${this.descriptor.name}/`)
    return { port: Number(this.upstream.port), path: transport === 'websocket' || prefixed ? url : path }
  }

  get remoteName(): string | undefined { return this.descriptor?.name }

  async snapshot(signal?: AbortSignal): Promise<PreviewSnapshot> {
    const upstream = this.upstream
    const hash = await this.fingerprint(signal)
    const build = upstream === this.upstream ? hash : null
    return { descriptor: this.copy(), build, available: build !== null }
  }

  // Fallback for rebuilds without HMR. An absolute deadline also bounds
  // servers that keep the connection active by trickling bytes.
  async fingerprint(signal?: AbortSignal): Promise<string | null> {
    const upstream = this.upstream
    if (!upstream || signal?.aborted) return null
    const limit = 8 * 1024 * 1024
    return new Promise<string | null>(resolve => {
      const req = request(upstream, { signal, headers: { 'Cache-Control': 'no-cache' } }, response => {
        response.on('error', () => resolve(null))
        if (response.statusCode !== 200 || Number(response.headers['content-length']) > limit) {
          req.destroy()
          resolve(null)
          return
        }
        const hash = createHash('sha256')
        let bytes = 0
        response.on('data', chunk => {
          bytes += chunk.length
          if (bytes > limit) { req.destroy(); resolve(null) }
          else hash.update(chunk)
        })
        response.on('end', () => resolve(hash.digest('hex')))
      })
      const timer = setTimeout(() => req.destroy(), 1500)
      req.once('close', () => { clearTimeout(timer); resolve(null) })
      req.once('error', () => resolve(null))
      req.end()
    })
  }
}
