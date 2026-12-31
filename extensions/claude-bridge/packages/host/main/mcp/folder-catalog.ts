// A folder's connectors at one point in time. A start needs only tool
// schemas. Registration and change detection include content and failures.
import { contentCatalog, type ExternalContentCatalog } from './content-catalog'
import type { LazyTools } from './lazy-tools'
import { startReport } from './start-report'
import type { ExternalToolSchema, ToolViews } from './tool-views'

type SessionTool = Omit<ExternalToolSchema, 'serverName'>
type Report = ReturnType<typeof startReport>

export class FolderCatalog {
  private readonly visible
  private all?: ExternalToolSchema[]
  private projected?: SessionTool[]
  private catalog?: ExternalContentCatalog
  private reports?: Report[]

  constructor(private readonly views: ToolViews, private readonly lazy: Pick<LazyTools, 'of'>, private readonly folder?: string) {
    this.visible = views.visible(folder)
  }

  get schemas(): ExternalToolSchema[] {
    return this.all ??= this.views.schemas(this.folder, this.visible)
  }

  /** The same wire schema at startup and on a later registration. */
  get tools(): SessionTool[] {
    return this.projected ??= this.schemas.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
  }

  get content(): ExternalContentCatalog {
    return this.catalog ??= contentCatalog(this.visible)
  }

  get servers(): Report[] {
    return this.reports ??= [...this.visible.values()].flatMap(state =>
      (state.config.enabled && startReport(state, this.lazy.of(state)?.length)) || [])
  }
}

export type CatalogLookup = (folder?: string) => FolderCatalog

/** Only for the duration of this publication. A folder without overrides
 *  shares the common view, including its tool names. */
export function readCatalogs(folders: Array<string | undefined>, read: CatalogLookup) {
  const catalogs = new Map(folders.map(folder => [folder, read(folder)]))
  // Preserve the existing change key, including the local connector name.
  const key = JSON.stringify([...catalogs.values()].map(c => [c.schemas, c.content, c.servers]))
  const lookup: CatalogLookup = folder => catalogs.get(folder) ?? catalogs.get(undefined)!
  return { key, lookup }
}
