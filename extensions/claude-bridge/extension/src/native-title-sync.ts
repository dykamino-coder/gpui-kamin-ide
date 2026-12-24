/** Only a name the person typed is sent; see native-session-titles.ts. */
export interface NativeTitle { id: string; title: string; source: 'custom' }
type PendingTitle = Omit<NativeTitle, 'id'> & { sent?: string; request?: AbortController }
// One request per conversation, retaining only currently saved native chats.
export class NativeTitleSync {
  private entries = new Map<string, PendingTitle>()
  private disposed = false
  private config = { serverUrl: '', token: '' }
  constructor(private readonly request: typeof fetch = fetch) {}

  update(config: { serverUrl: string; token: string }, names: readonly NativeTitle[]): void {
    if (this.disposed) return
    this.config = { ...config }
    const wanted = new Set(names.map(name => name.id))
    for (const [id, entry] of this.entries) {
      if (!wanted.has(id)) { entry.request?.abort(); this.entries.delete(id) }
    }
    for (const { id, title, source } of names) {
      let entry = this.entries.get(id)
      if (!entry) this.entries.set(id, entry = { title, source })
      entry.title = title
      entry.source = source
      if (!config.serverUrl || !config.token || entry.request) continue
      this.send(config, id, entry)
    }
  }

  private send(config: { serverUrl: string; token: string }, id: string, entry: PendingTitle): void {
    let url: URL
    try {
      url = new URL(config.serverUrl)
      url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
      url.pathname = `/api/conversations/${encodeURIComponent(id)}/title`
      url.search = ''; url.hash = ''
    } catch { return }
    const { title, source } = entry
    const fingerprint = JSON.stringify([config.serverUrl, config.token, title, source])
    if (entry.sent === fingerprint) return
    const controller = new AbortController()
    entry.request = controller
    void this.request(url, {
      method: 'PUT', headers: { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, source }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
    }).then(async response => {
      if (response.ok) entry.sent = fingerprint
      await response.body?.cancel()
    }).catch(() => {}).finally(() => {
      entry.request = undefined
      // A rename during the request publishes the newest native name next.
      if (!this.disposed && this.entries.get(id) === entry &&
        (entry.title !== title || entry.source !== source || this.config.serverUrl !== config.serverUrl || this.config.token !== config.token)) {
        this.send(this.config, id, entry)
      }
    })
  }

  dispose(): void {
    this.disposed = true
    for (const entry of this.entries.values()) entry.request?.abort()
    this.entries.clear()
  }
}
