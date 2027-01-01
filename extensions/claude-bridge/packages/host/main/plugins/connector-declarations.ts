// Where a plugin declares its connectors: `.mcp.json`, which always counts, and
// `mcpServers` of its manifest (a file, an object, or a list of them).
import fs from 'node:fs'
import path from 'node:path'
import { inside } from './source'
import { findPluginManifest } from './manifest-file'
import { isRecord } from '@kamin/bridge-contracts/is-record'

/** `path`: what the folder names inside are relative to. */
export interface ConnectorFile { path: string; value: Record<string, any> }

const isObject = (value: unknown): value is Record<string, any> => isRecord(value)

/** In the order they count: a later server replaces one of its name. `manifest`: the effective one. */
export async function connectorFiles(root: string, name: string, manifest: Record<string, unknown>): Promise<ConnectorFile[]> {
  const files: ConnectorFile[] = []
  const add = async (file: string) => {
    if (files.some((one) => one.path === file)) return
    const raw = await fs.promises.readFile(file, 'utf-8').catch(() => null)
    if (raw === null) return
    try {
      const value: unknown = JSON.parse(raw)
      if (isObject(value)) files.push({ path: file, value })
    } catch { /* the connectors list shows none of it */ }
  }
  await add(path.join(root, '.mcp.json'))
  const declared = manifest.mcpServers
  for (const item of Array.isArray(declared) ? declared : [declared]) {
    if (isObject(item)) {
      // `${CLAUDE_PLUGIN_ROOT}` is found from the manifest's own place.
      files.push({ path: findPluginManifest(root)?.file ?? path.join(root, '.claude-plugin', 'plugin.json'), value: { mcpServers: item } })
    } else if (typeof item === 'string') {
      const file = inside(root, item)
      if (/\.(?:mcpb|dxt)$/i.test(item)) console.warn(`[MCP] ${name}: .mcpb bundles not supported (${item})`)
      else if (file) await add(file)
      else console.warn(`[MCP] ${name}: refusing config path outside plugin root (${item})`)
    }
  }
  return files
}

/** Its connectors as the files write them, with no value of the person filled in. */
export async function declaredConnectors(root: string, name: string, manifest: Record<string, unknown>): Promise<Map<string, Record<string, any>>> {
  const found = new Map<string, Record<string, any>>()
  for (const { value } of await connectorFiles(root, name, manifest)) {
    for (const [server, entry] of Object.entries<unknown>(value.mcpServers ?? value))
      if (server !== 'mcpServers' && isObject(entry) && entry.disabled !== true) found.set(server, entry)
  }
  return found
}
