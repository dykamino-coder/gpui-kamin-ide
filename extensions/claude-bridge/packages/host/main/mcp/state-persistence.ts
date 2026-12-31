// State persistence for `McpServerManager`. Owns:
//   1. Legacy electron-store cache (gradual deprecation, kept for migration).
//   2. The tool schemas of stdio connectors, kept between runs.
// The connectors themselves live in `mcp.json`: ./own-connectors.ts.
//
// All functions are pure / class-free so the manager file shrinks and the
// FS-touching code can be unit-tested in isolation.

import { createHash } from 'node:crypto'
import { enqueueState, jsonChunks, replaceFile } from '../../state-writer'
import fs from 'fs'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { readForUpdate, readJsonFile, UnreadableStateError } from '../durable-file'
import { bridgeStatePath } from '../bridge-state'

/** Tiny JSON-file store replacing electron-store (KaminIDE VSIX). This is the
 *  LEGACY persistence layer — current code clears it on every save and uses
 *  `mcp.json` as the source of truth, so it exists only for a one-time
 *  migration. */
class McpLegacyStore {
  constructor(readonly file: string) {}

  private decode(value: unknown) {
    const data = value as { mcpServers: ExternalMcpServerConfig[] }
    if (!Array.isArray(data?.mcpServers)) throw new UnreadableStateError(this.file, new Error('expected connectors'), true)
    return data
  }

  get(key: 'mcpServers'): ExternalMcpServerConfig[] {
    try {
      const value = readJsonFile(this.file)
      return value === undefined ? [] : this.decode(value)[key]
    } catch (error) {
      console.warn('[MCP] Cannot migrate the legacy connectors:', error)
      return []
    }
  }

  async set(key: 'mcpServers', value: ExternalMcpServerConfig[]): Promise<void> {
    const snapshot = structuredClone(value)
    await enqueueState(this.file, async () => {
      const saved = await readForUpdate(this.file, data => this.decode(data))
      await replaceFile(this.file, jsonChunks({ ...saved, [key]: snapshot }, true), { durable: false })
    }, this)
  }
}

let _store: McpLegacyStore | null = null

export function getMcpStore(): McpLegacyStore {
  const file = bridgeStatePath('mcp-servers.json')
  if (_store?.file !== file) _store = new McpLegacyStore(file)
  return _store
}

// The kept tools of the stdio connectors that start at their first call
// (./lazy-tools.ts), by the hash of how each connects: an edited command finds none.

export interface CachedToolSchema {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}
type ToolSchemas = Record<string, CachedToolSchema[]>

// A discovery run without the previous snapshot cannot safely replace it.
const incomplete = new WeakSet<ToolSchemas>()
const schemaFile = () => bridgeStatePath('mcp-tool-schemas.json')
export const toolSchemaKey = (fingerprint: string): string => createHash('sha256').update(fingerprint).digest('hex')
const isKey = (key: string): boolean => /^[0-9a-f]{64}$/.test(key)

/** A partial entry must trigger discovery, never hide a connector or break
 *  publication of the other servers in the same snapshot. */
const isWhole = (tools: unknown): tools is CachedToolSchema[] =>
  Array.isArray(tools) && tools.length > 0 && tools.every(t =>
    t && typeof t.name === 'string' && t.name.trim() && typeof t.description === 'string' &&
    t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema))

export function loadToolSchemaCache(): ToolSchemas {
  const file = schemaFile()
  try {
    const parsed = readJsonFile(file)
    if (parsed === undefined) return {}
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new UnreadableStateError(file, new Error('expected a schema map'), true)
    }
    const kept: ToolSchemas = Object.create(null)
    for (const [key, tools] of Object.entries(parsed)) if (isWhole(tools)) kept[isKey(key) ? key : toolSchemaKey(key)] = tools
    // Versions before 1.1.5 named an entry by the connection itself, env and all.
    if (!Object.keys(parsed).every(isKey)) {
      void saveToolSchemaCache(kept, true)
    }
    return kept
  } catch (error) {
    console.warn('[MCP] The kept tool schemas are unreadable:', error)
    if (!(error instanceof UnreadableStateError && error.damaged)) {
      const unavailable = {}
      incomplete.add(unavailable)
      return unavailable
    }
    // This disposable cache can contain old connection secrets. Do not archive those.
    void enqueueState(file, () => fs.promises.rm(file, { force: true }))
      .catch(() => console.warn('[MCP] Could not remove the damaged schema file'))
    return {}
  }
}

/** Only this user reads the file. Preserve a private snapshot across yields.
 * Legacy cleanup stays ordered with later discovery writes for this profile. */
export async function saveToolSchemaCache(cache: ToolSchemas, migrate = false): Promise<void> {
  if (incomplete.has(cache)) return
  try {
    const file = schemaFile()
    const snapshot = structuredClone(cache)
    await enqueueState(file, async () => {
      try { await replaceFile(file, jsonChunks(snapshot, true)) }
      finally { if (migrate) await fs.promises.rm(`${file}.tmp`, { force: true }) }
    }, migrate ? undefined : schemaFile)
  } catch (error) {
    console.warn('[MCP] The tool schemas were not kept; their connectors start with the next launch:', error)
  }
}
