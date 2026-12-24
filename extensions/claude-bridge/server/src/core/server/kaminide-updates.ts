/**
 * KaminIDE self-update feed: the installer in `./installer/`, its manifest with
 * a checksum, and the file itself with resumable (Range) downloads.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Context, Hono } from 'hono'

interface Installer {
  path: string
  name: string
  version: string
}

/** NSIS `KaminIDE_X.Y.Z_x64-setup.exe` only; the newest version wins. */
function findInstaller(dirs: readonly string[]): Installer | null {
  for (const dir of dirs) {
    const resolved = path.resolve(dir)
    if (!fs.existsSync(resolved)) continue
    let best: Installer | null = null
    for (const name of fs.readdirSync(resolved)) {
      const version = /^kamin.*?(\d+\.\d+\.\d+).*setup.*\.exe$/i.exec(name)?.[1]
      if (version && (!best || isNewer(version, best.version)))
        best = { path: path.join(resolved, name), name, version }
    }
    if (best) return best
  }
  return null
}

/** True iff semver `a` > `b` (plain numeric X.Y.Z; missing parts → 0). */
function isNewer(a: string, b: string): boolean {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d > 0
  }
  return false
}

/** SHA-256 of the current installer, read once per file. */
function checksums(): (file: string, stat: fs.Stats) => Promise<string> {
  let known: { key: string; sha256: Promise<string> } | undefined
  return (file, stat) => {
    const key = `${file}:${stat.size}:${stat.mtimeMs}`
    if (known?.key === key) return known.sha256
    const hash = createHash('sha256')
    const sha256 = pipeline(fs.createReadStream(file), hash).then(() => hash.digest('hex'))
    known = { key, sha256 }
    sha256.catch(() => {
      if (known?.key === key) known = undefined
    })
    return sha256
  }
}

/** First byte of an open-ended `Range: bytes=N-`; anything else is the whole file. */
function rangeStart(header: string | undefined, size: number): number {
  const start = Number(/^bytes=(\d+)-$/.exec(header ?? '')?.[1] ?? 0)
  return start < size ? start : 0
}

export function mountKaminideUpdates(app: Hono, dirs: readonly string[] = ['./installer', './dist/electron']): void {
  const checksum = checksums()

  // 204: up to date. The URL ends with the file name, the client saves under it.
  app.get('/updates/kaminide/:target/:arch/:current', async (c) => {
    const found = findInstaller(dirs)
    if (!found || !isNewer(found.version, c.req.param('current'))) return c.body(null, 204)
    const stat = fs.statSync(found.path)
    const base = c.req.url.replace(/\/updates\/kaminide\/.*$/, '')
    return c.json({
      version: found.version,
      pub_date: new Date(stat.mtimeMs).toISOString(),
      url: `${base}/updates/kaminide/artifact/${encodeURIComponent(found.name)}`,
      sha256: await checksum(found.path, stat),
      size: stat.size,
      notes: `KaminIDE ${found.version}`,
    })
  })

  // The name in the path is the client's; the current installer is served.
  const artifact = (c: Context) => {
    const found = findInstaller(dirs)
    if (!found) return c.text('No update artifact', 404)
    const { size } = fs.statSync(found.path)
    const start = rangeStart(c.req.header('range'), size)
    c.header('Content-Type', 'application/octet-stream')
    c.header('Content-Disposition', `attachment; filename="${found.name}"`)
    c.header('Accept-Ranges', 'bytes')
    c.header('Content-Length', String(size - start))
    if (start > 0) c.header('Content-Range', `bytes ${start}-${size - 1}/${size}`)
    const stream = fs.createReadStream(found.path, { start })
    stream.on('error', () => stream.destroy())
    return c.body(stream as unknown as ReadableStream, start > 0 ? 206 : 200)
  }
  app.get('/updates/kaminide/artifact/:name', artifact)
  app.get('/updates/kaminide/artifact', artifact)
}
