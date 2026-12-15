import { link, mkdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const marker = 'TRACKER_NOT_LOADED'
const projects = 40

async function populate(dir: string, i: number, packages: number) {
  const nested = path.join(dir, 'project-' + i, 'nested')
  const modules = path.join(nested, 'node_modules')
  await mkdir(modules, { recursive: true })
  await writeFile(path.join(nested, 'index.ts'), i < 3 ? marker : 'other')
  // Keep hard-link groups small on NTFS. Every package still contains
  // a real matching file, but removing a link updates fewer siblings.
  let source: string | undefined
  let canLink = true
  for (let j = 0; j < packages; j++) {
    const pkg = path.join(modules, 'package-' + j)
    await mkdir(pkg)
    const file = path.join(pkg, 'bad.ts')
    if (source && canLink && (process.platform !== 'win32' || j % 16 !== 0)) {
      try {
        await link(source, file)
        continue
      } catch (error) {
        if (!['EPERM', 'ENOSYS', 'ENOTSUP', 'EMLINK', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? ''))
          throw error
        canLink = false
      }
    }
    await writeFile(file, marker)
    source = file
  }
}

export async function buildSearchTree(dir: string, packages: number) {
  const start = performance.now()
  // Wait for all writers before cleanup even when one directory fails.
  const results = await Promise.allSettled(Array.from({ length: projects }, (_, i) => populate(dir, i, packages)))
  for (const result of results) if (result.status === 'rejected') throw result.reason
  console.log(JSON.stringify({ packages: packages * projects, setupMs: performance.now() - start }))
}

export async function removeSearchFixture(root: string, parent: string) {
  if (path.dirname(root) !== path.resolve(parent) || !path.basename(root).startsWith('bridge-grep-'))
    throw Error('unexpected fixture root')
  const start = performance.now()
  await rm(root, { recursive: true, force: true, maxRetries: 5 })
  console.log(JSON.stringify({ cleanupMs: performance.now() - start }))
}
