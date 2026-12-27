// The tools of a stdio connector that is not running. Every such connector is a
// process of its own (measured: about 950 MB for an idle set of common ones),
// so it starts at its first call; until then its tools come from the schemas
// kept on disk. One without kept schemas starts at once, or its tools would
// never appear. KAMIN_EAGER_EXTERNAL_MCP=1 starts all of them.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { isDeepStrictEqual } from 'node:util'
import { loadToolSchemaCache, saveToolSchemaCache, toolSchemaKey, type CachedToolSchema } from './state-persistence'
import type { McpServerState } from './transports/context'

const LAZY_STDIO_MCP = process.env.KAMIN_EAGER_EXTERNAL_MCP !== '1'

export function isStdio(config: ExternalMcpServerConfig): boolean {
  return config.type !== 'http' && config.type !== 'sse' && config.type !== 'ws'
}

/** Identity of a server's CONNECTION config: everything that decides how and
 *  where it connects. Tells the same server found again by a re-scan (left as it
 *  is) from one the user edited (stopped and connected afresh). Excludes
 *  cosmetic and source fields (name, sourcePath, enabled). */
export function mcpConnectionFingerprint(c: ExternalMcpServerConfig): string {
  // The project root is appended only when present, so fingerprints (and the
  // schemas kept under them) of every other server stay unchanged.
  return JSON.stringify([c.type, c.command ?? null, c.args ?? null, c.url ?? null,
    c.env ?? null, c.workingDirectory ?? null, c.headers ?? null,
    ...(c.projectRoot ? [c.projectRoot] : [])])
}

/** What a connector's tools are kept under. The fingerprint holds its env and
 *  headers with their tokens, so only its hash goes to the disk. */
const keptKey = (config: ExternalMcpServerConfig): string => toolSchemaKey(mcpConnectionFingerprint(config))

export class LazyTools {
  private readonly kept: Record<string, CachedToolSchema[]> = loadToolSchemaCache()

  /** Whether the connector may stay stopped until its first call. */
  canWait(state: McpServerState): boolean {
    return LAZY_STDIO_MCP && isStdio(state.config) && state.status !== 'connected'
      && !!this.kept[keptKey(state.config)]?.length
  }

  /** The kept tools of a stopped connector that a call would start. */
  of(state: McpServerState, toStart = false): CachedToolSchema[] | null {
    if (!LAZY_STDIO_MCP) return null
    if (state.permanentFailure || !state.config.enabled || !isStdio(state.config)) return null
    // A call waits for a start already going on, and may repeat a failed one.
    if (toStart ? state.status === 'connected' || state.status === 'error' : state.status !== 'disconnected' || state.error) return null
    return this.kept[keptKey(state.config)] ?? null
  }

  /** A removed connector must not lend its tools to a later one with the same connection. */
  forget(config: ExternalMcpServerConfig): void {
    if (this.drop(keptKey(config))) void saveToolSchemaCache(this.kept)
  }

  /** Keeps the tools of the connectors that run now. */
  harvest(states: Iterable<McpServerState>): void {
    let dirty = false
    for (const state of states) {
      if (state.status !== 'connected' || !isStdio(state.config)) continue
      const key = keptKey(state.config)
      if (state.toolSchemas.size === 0) {
        dirty = this.drop(key) || dirty
        continue
      }
      const schemas: CachedToolSchema[] = [...state.toolSchemas.values()].map(tool => ({
        name: tool.name,
        description: tool.description || `Tool from ${state.config.name}`,
        inputSchema: tool.inputSchema || { type: 'object', properties: {} },
      }))
      if (isDeepStrictEqual(this.kept[key], schemas)) continue
      this.kept[key] = schemas
      dirty = true
    }
    if (dirty) void saveToolSchemaCache(this.kept)
  }

  private drop(key: string): boolean {
    if (!this.kept[key]) return false
    delete this.kept[key]
    return true
  }
}
