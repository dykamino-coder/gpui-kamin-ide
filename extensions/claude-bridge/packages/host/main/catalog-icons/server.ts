// MCP serverInfo.icons. Only a server that answered can supply an address.
// Cache by connector so a subsequent offline start can still show its picture.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { ExternalMcpServerConfig } from '@kamin/bridge-contracts/mcp-types'
import { bridgeStatePath } from '../bridge-state'
import { downloadServerIcon } from '../mcp/transports/server-icon'
import { imageUrl, iconLimit } from './image'
import { readImage } from './local'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')
export interface ServerIcon { id: string; src?: string; mime?: string }

export function connectorId(c: ExternalMcpServerConfig): string {
  return digest(JSON.stringify([c.name, c.sourcePath, c.type, c.url, c.command, c.args]))
}

export function offeredIcon(c: ExternalMcpServerConfig, icons: unknown): ServerIcon | undefined {
  if (!Array.isArray(icons)) return
  for (const icon of icons.slice(0, 12)) {
    const src = icon?.src
    if (typeof src !== 'string' || src.length > Math.ceil(iconLimit / 3) * 4 + 80) continue
    const mime = typeof icon.mimeType === 'string' ? icon.mimeType.toLowerCase() : undefined
    if (mime && !/^image\/(png|jpe?g|svg\+xml)$/.test(mime)) continue
    if (/^data:image\/(png|jpe?g|svg\+xml);base64,/i.test(src)) return { id: connectorId(c), src, mime }
    if (!c.url || c.type === 'stdio' || src.length > 4096) continue
    try {
      const origin = new URL(c.url)
      const url = new URL(src)
      if (url.protocol === 'https:' && url.origin === origin.origin && !url.username && !url.password) {
        return { id: connectorId(c), src: url.href, mime }
      }
    } catch { /* unsupported address */ }
  }
}

const day = 86_400_000

async function store(dir: string, file: string, bytes: Buffer) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, randomUUID())
  await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' })
  try { await rename(temp, file) } finally { await unlink(temp).catch(() => {}) }
  const names = (await readdir(dir)).filter(name => /^[a-f0-9]{64}$/.test(name))
  if (names.length <= 48) return
  const entries = await Promise.all(names.map(async name => {
    const at = path.join(dir, name)
    return { at, time: (await stat(at)).mtimeMs }
  }))
  for (const entry of entries.sort((a, b) => b.time - a.time).slice(48)) await unlink(entry.at)
}

export async function serverImage({ id, src, mime }: ServerIcon): Promise<string | null> {
  const dir = bridgeStatePath('catalog-icons')
  const file = path.join(dir, id)
  const saved = await readImage(file, dir)
  const cached = saved && imageUrl(saved)
  if (!src || (cached && Date.now() - (await stat(file)).mtimeMs < day)) return cached
  const bytes = await downloadServerIcon(src, mime).catch(() => null)
  const result = bytes && imageUrl(bytes, mime)
  if (!bytes || !result) return cached
  await store(dir, file, bytes).catch(() => {}) // Read-only profiles can still display it this session.
  return result
}
