// MCP serverInfo.icons. Only a server that answered can supply an address.
// Cache by connector so a subsequent offline start can still show its picture.
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { bridgeStatePath } from '../bridge-state'
import { downloadServerIcon } from '../mcp/transports/server-icon'
import { imageUrl, iconLimit } from './image'
import { readImage } from './local'
import { mcpConnectionFingerprint } from '../mcp/lazy-tools'
import type { McpServerState } from '../mcp/transports/context'

export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

interface Candidate { src: string; mime?: string }
export interface ServerIcon {
  id: string
  revision?: string
  offers: Candidate[]
  cancel: AbortController
  owner: WeakRef<McpServerState>
}

function candidates(c: McpServerState['config'], icons: unknown): Candidate[] {
  if (!Array.isArray(icons)) return []
  const offers: Candidate[] = []
  let left = Math.ceil(iconLimit / 3) * 4 + 80
  for (const icon of icons.slice(0, 12)) {
    const src = icon?.src
    if (typeof src !== 'string' || src.length > left) continue
    const mime = typeof icon.mimeType === 'string' ? icon.mimeType.toLowerCase() : undefined
    if (mime && !/^image\/(png|jpe?g|svg\+xml)$/.test(mime)) continue
    if (/^data:image\/(png|jpe?g|svg\+xml);base64,/i.test(src)) offers.push({ src, mime })
    else {
      if (!c.url || c.type === 'stdio' || src.length > 4096) continue
      try {
        const url = new URL(src)
        if (url.protocol !== 'https:' || url.origin !== new URL(c.url).origin || url.username || url.password) continue
        offers.push({ src: url.href, mime })
      } catch { continue }
    }
    left -= src.length
    if (offers.length === 3) break
  }
  return offers
}

const identity = (c: McpServerState['config']) =>
  digest(JSON.stringify([c.name, c.sourceType, c.sourcePath, c.oauth, mcpConnectionFingerprint(c)]))

// Удаление, публикация и следующее чтение одного файла идут в порядке ответов.
const writing = new Map<string, Promise<void>>()
function update(id: string, write: () => Promise<void>) {
  const done = (writing.get(id) ?? Promise.resolve()).then(write).catch(() => {})
  writing.set(id, done)
  return done.finally(() => { if (writing.get(id) === done) writing.delete(id) })
}

export function serverSource(state: McpServerState, answered: boolean, icons?: unknown): ServerIcon {
  const id = identity(state.config)
  const offers = answered ? candidates(state.config, icons) : []
  const revision = answered ? digest(JSON.stringify(offers)) : undefined
  if (answered) {
    try {
      const file = bridgeStatePath('catalog-icons', id)
      void update(id, async () => {
        if (offers.length) {
          const header = await readImage(file, path.dirname(file), iconLimit + 64, 64)
          if (header?.toString('ascii') === revision) return
        }
        await unlink(file)
      })
    } catch { /* нет профиля */ }
  }
  return { id, offers, revision, cancel: new AbortController(), owner: new WeakRef(state) }
}

async function store(dir: string, file: string, bytes: Buffer, live: () => boolean) {
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = path.join(dir, randomUUID())
  await writeFile(temp, bytes, { mode: 0o600, flag: 'wx' })
  try { if (live()) await rename(temp, file) } finally { await unlink(temp).catch(() => {}) }
  const names = (await readdir(dir)).filter(name => /^[a-f0-9]{64}$/.test(name))
  if (names.length <= 256) return
  const entries = await Promise.all(names.map(async name => {
    const at = path.join(dir, name)
    return { at, time: (await stat(at)).mtimeMs }
  }))
  for (const entry of entries.sort((a, b) => b.time - a.time).slice(256)) await unlink(entry.at)
}

export async function serverImage(source: ServerIcon): Promise<string | null> {
  const { id, revision, offers, cancel, owner } = source
  if (revision && !offers.length) return null
  const dir = bridgeStatePath('catalog-icons')
  const file = path.join(dir, id)
  await writing.get(id)
  const saved = await readImage(file, dir, iconLimit + 64)
  const age = saved ? Date.now() - ((await stat(file).catch(() => null))?.mtimeMs ?? 0) : Infinity
  const same = !revision || saved?.toString('ascii', 0, 64) === revision
  const cached = saved && same && age < 86_400_000 ? imageUrl(saved.subarray(64)) : null
  if (!revision || cached) return cached
  const live = () => {
    const state = owner.deref()
    return !cancel.signal.aborted && state?.config.enabled === true && state.status === 'connected' && identity(state.config) === id
  }
  if (!live()) return cached
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(4000)])
  const budget = { left: iconLimit }
  for (const offer of offers) {
    if (!live() || signal.aborted || !budget.left) break
    const data = await downloadServerIcon(offer.src, budget, signal).catch(() => null)
    if (!data || !live()) continue
    const url = imageUrl(data.bytes, offer.mime, data.type)
    if (!url || !live()) continue
    await update(id, () => store(dir, file, Buffer.concat([Buffer.from(revision), data.bytes]), live))
    return live() ? url : null
  }
  return cached
}
