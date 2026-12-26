// State persistence for `McpServerManager` — extracted from `manager.ts`
// (Sprint 2 / Stage C, C3). Owns:
//   1. Legacy electron-store cache (gradual deprecation, kept for migration).
//   2. The tool schemas of stdio connectors, kept between runs.
// The connectors themselves live in `mcp.json`: ./own-connectors.ts.
//
// All functions are pure / class-free so the manager file shrinks and the
// FS-touching code can be unit-tested in isolation.

import { createHash } from 'node:crypto'
import path from 'path'
import fs from 'fs'
import type { ExternalMcpServerConfig } from '../../shared/types'
import { replaceState } from '../../atomic-state'
import { bridgeStatePath } from '../bridge-state'

/** Tiny JSON-file store replacing electron-store (KaminIDE VSIX). This is the
 *  LEGACY persistence layer — current code clears it on every save and uses
 *  `mcp.json` as the source of truth, so it exists only for a one-time
 *  migration. */
class McpLegacyStore {
  private data: { mcpServers: ExternalMcpServerConfig[] }

  constructor(readonly file: string) {
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (!Array.isArray(this.data.mcpServers)) this.data.mcpServers = []
    } catch {
      this.data = { mcpServers: [] }
    }
  }
  get(key: 'mcpServers'): ExternalMcpServerConfig[] { return this.data[key] }
  set(key: 'mcpServers', value: ExternalMcpServerConfig[]): void {
    this.data[key] = value
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      const tmp = `${this.file}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8')
      fs.renameSync(tmp, this.file)
    } catch { /* best-effort */ }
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
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const kept: ToolSchemas = Object.create(null)
    for (const [key, tools] of Object.entries(parsed)) if (isWhole(tools)) kept[isKey(key) ? key : toolSchemaKey(key)] = tools
    // Versions before 1.1.5 named an entry by the connection itself, env and all.
    if (!Object.keys(parsed).every(isKey)) {
      saveToolSchemaCache(kept)
      fs.rmSync(`${file}.tmp`, { force: true })
    }
    return kept
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    // Without them each connector starts once and its tools are kept anew.
    console.warn('[MCP] The kept tool schemas are unreadable:', error instanceof SyntaxError ? 'the file is not JSON' : error)
    // What cannot be read can still hold the env of a connector.
    if (error instanceof SyntaxError) fs.rmSync(file, { force: true })
    return {}
  }
}

/** Only this user reads the file. */
export function saveToolSchemaCache(cache: ToolSchemas): void {
  try {
    const file = schemaFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    replaceState(file, JSON.stringify(cache, null, 2))
  } catch (error) {
    console.warn('[MCP] The tool schemas were not kept; their connectors start with the next launch:', error)
  }
}
