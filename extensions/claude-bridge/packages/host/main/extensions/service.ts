// The list of extensions kept true for its readers: each change of what it is
// made of is told once, with the version of the new list.
import type { ExtensionAsk, ExtensionList } from '@kamin/bridge-contracts/extension-item'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import type { CompatibilityAsk } from '@kamin/bridge-contracts/plugin-compatibility'
import { connectorItems } from './connector-items'
import type { ServerReport } from './engines'
import { extensionList, readExtensionFiles, type ExtensionFiles } from './list'

export interface ExtensionSources {
  /** The folder the host works in. */
  folder: () => string | null
  connectors: {
    getServers(): ExternalMcpServerInfo[]
    /** Finds them anew and connects those that are on. */
    initAll(): Promise<void>
    testServer(id: string): Promise<unknown>
  }
  report: (ask: Required<Pick<CompatibilityAsk, 'read'>> & { cwd?: string }) => Promise<ServerReport>
  announce: (version: string) => void
}

export class Extensions {
  /** The version of the last list of the host's own folder; none: nobody has asked. */
  private known: string | undefined
  private following: Promise<void> | undefined
  private again = false
  /** What the folder's files said at the last read; none: they are others since. */
  private files: ExtensionFiles | undefined
  private fileChanges = 0

  constructor(private readonly sources: ExtensionSources) {}

  list({ cwd }: ExtensionAsk = {}): Promise<ExtensionList> {
    return this.read(cwd, 'ready')
  }

  /** After a change made here: the server's report is read anew too. */
  refreshed(): Promise<ExtensionList> {
    return this.read(undefined, 'again')
  }

  /** Reads everything anew: the files, the connectors, the server's report. The
   *  connectors of the extension `id`, or itself when it is one, are tried too. */
  async check({ cwd, id }: ExtensionAsk & { id?: string } = {}): Promise<ExtensionList> {
    const { connectors } = this.sources
    await connectors.initAll()
    if (id !== undefined) {
      const own = connectorItems(connectors.getServers(), cwd ?? this.sources.folder())
        .filter(({ item }) => item.enabled && (item.id === id || item.id.startsWith(`${id}/`)))
      await Promise.all(own.map(({ server }) => connectors.testServer(server)))
    }
    const list = await this.read(cwd, 'again')
    if (id !== undefined && !list.items.some((item) => item.id === id)) throw new Error(`There is no extension ${id}.`)
    return list
  }

  /** The files or the server's report are others. */
  readonly changed = (): void => {
    this.fileChanges++
    this.files = undefined
    this.follow()
  }

  /** Only a connector is another one: the files are not read again for it. */
  readonly connectorsChanged = (): void => this.follow()

  /** The changes of one moment are read together. */
  private follow(): void {
    if (this.known === undefined) return
    this.again = true
    this.following ??= (async () => {
      while (this.again) {
        this.again = false
        await this.read(undefined, 'settled', true).catch((error) => console.warn('[extensions] The list was not read:', error))
      }
      this.following = undefined
    })()
  }

  /** `kept`: files read before will do. */
  private async read(asked: string | undefined, read: CompatibilityAsk['read'], kept = false): Promise<ExtensionList> {
    const folder = this.sources.folder()
    const cwd = asked ?? folder
    const report = await this.sources.report({ read, ...(cwd ? { cwd } : {}) })
    const changes = this.fileChanges
    const files = (kept && this.files?.cwd === cwd && this.files) || await readExtensionFiles(cwd)
    const list = extensionList(files, this.sources.connectors.getServers(), report)
    if (cwd === folder) {
      if (changes === this.fileChanges) this.files = files
      this.learn(list.version)
    }
    return list
  }

  private learn(version: string): void {
    const before = this.known
    this.known = version
    if (before !== undefined && before !== version) this.sources.announce(version)
  }
}
