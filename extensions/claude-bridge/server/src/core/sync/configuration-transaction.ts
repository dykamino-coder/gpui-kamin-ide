import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { engineDrivers } from '../pty/engine-drivers'
import { engineEnabled } from '../engine/engine-enablement'
import { getProjectSyncDir, getUserSyncDir } from './storage'
import { warnLog } from '../logging'

async function fingerprint(root: string): Promise<string> {
  const hash = crypto.createHash('sha256')
  async function walk(dir: string, prefix: string): Promise<void> {
    if (!fs.existsSync(dir)) return
    for (const entry of (await fsp.readdir(dir, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const relative = `${prefix}/${entry.name}`
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) await walk(file, relative)
      else if (entry.isFile()) hash.update(JSON.stringify([relative, (await fsp.readFile(file)).toString('base64')]))
    }
  }
  await walk(root, '')
  return hash.digest('hex')
}

/** The caller owns the per-user snapshot lock throughout this transaction. */
export async function configurationTransaction(tokenHash: string, cwd?: string) {
  const destination = cwd ? getProjectSyncDir(tokenHash, cwd) : getUserSyncDir(tokenHash)
  await fsp.mkdir(path.dirname(destination), { recursive: true })
  const candidate = await fsp.mkdtemp(`${destination}.candidate-`)
  try {
    if (fs.existsSync(destination)) await fsp.cp(destination, candidate, { recursive: true })
  } catch (error) {
    await fsp.rm(candidate, { recursive: true, force: true })
    throw error
  }
  let committed = false
  return {
    directory: candidate,
    async commit() {
      if ((await fingerprint(destination)) === (await fingerprint(candidate))) return false
      const projects = new Set<string>(cwd ? [cwd] : [''])
      if (!cwd) {
        const root = path.dirname(getProjectSyncDir(tokenHash, '_'))
        if (fs.existsSync(root))
          for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
            const marker = path.join(root, dir.name, '_projectPath.txt')
            if (dir.isDirectory() && fs.existsSync(marker)) projects.add(fs.readFileSync(marker, 'utf8'))
          }
      }
      for (const project of projects) {
        const roots = {
          user: cwd ? getUserSyncDir(tokenHash) : candidate,
          project: cwd ? candidate : project ? getProjectSyncDir(tokenHash, project) : undefined,
        }
        for (const driver of engineDrivers())
          if (engineEnabled(driver.id)) driver.userConfiguration?.validate?.(tokenHash, project, roots)
      }
      const backup = `${candidate}.previous`
      const existed = fs.existsSync(destination)
      if (existed) fs.renameSync(destination, backup)
      try {
        fs.renameSync(candidate, destination)
        committed = true
      } catch (error) {
        if (existed) fs.renameSync(backup, destination)
        throw error
      }
      try {
        fs.rmSync(backup, { recursive: true, force: true })
      } catch {
        warnLog('Configuration published; previous snapshot cleanup deferred')
      }
      return true
    },
    dispose() {
      if (!committed) fs.rmSync(candidate, { recursive: true, force: true })
    },
  }
}
