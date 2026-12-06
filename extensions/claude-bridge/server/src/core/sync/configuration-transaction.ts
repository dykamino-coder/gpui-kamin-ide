import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { engineDrivers } from '../pty/engine-drivers'
import { engineEnabled } from '../engine/engine-enablement'
import { getProjectSyncDir, getUserSyncDir, publishedProjects } from './storage'
import { warnLog } from '../logging'

export interface ConfigurationRejection {
  engine: string
  projectPath: string
  error: string
}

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

// An engine's verdict depends only on the token, the project path and the
// content of the user and project roots. A user upload re-checks every
// published project, so repeating unchanged checks would block the event loop
// for seconds per upload (32 projects x ~0.4 s on the acceptance stand).
const verdicts = new Map<string, { content: string; error?: string }>()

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
  const configurationErrors: ConfigurationRejection[] = []
  return {
    directory: candidate,
    configurationErrors,
    async commit() {
      const candidateContent = await fingerprint(candidate)
      const changed = (await fingerprint(destination)) !== candidateContent
      const projects = new Set<string>(cwd ? [cwd] : [''])
      if (!cwd) {
        for (const project of publishedProjects(tokenHash)) projects.add(project.projectPath)
      }
      const fixedRoot = cwd ? getUserSyncDir(tokenHash) : undefined
      const fixedContent = fixedRoot ? await fingerprint(fixedRoot) : ''
      for (const project of projects) {
        const projectRoot = cwd ? candidate : project ? getProjectSyncDir(tokenHash, project) : undefined
        const roots = { user: fixedRoot ?? candidate, project: projectRoot }
        const content = cwd
          ? `${fixedContent}:${candidateContent}`
          : `${candidateContent}:${projectRoot ? await fingerprint(projectRoot) : ''}`
        for (const driver of engineDrivers()) {
          if (!engineEnabled(driver.id) || !driver.userConfiguration?.validate) continue
          const key = JSON.stringify([tokenHash, driver.id, project])
          let verdict = verdicts.get(key)
          if (verdict?.content !== content) {
            verdict = { content }
            try {
              driver.userConfiguration.validate(tokenHash, project, roots)
            } catch (error) {
              verdict.error = String(error)
            }
            verdicts.set(key, verdict)
          }
          if (verdict.error !== undefined)
            configurationErrors.push({ engine: driver.id, projectPath: project, error: verdict.error })
        }
      }
      // Source files are shared. Conversion rejection belongs to the engine's
      // transaction and must not prevent another engine from accepting them.
      if (!changed) return false
      const backup = `${destination}.previous`
      // A failed cleanup must not let the next publication overwrite a backup.
      if (fs.existsSync(backup)) fs.rmSync(backup, { recursive: true })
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
      } catch (error) {
        warnLog('Configuration published; previous snapshot cleanup deferred', { destination, error: String(error) })
      }
      return true
    },
    dispose() {
      if (!committed) fs.rmSync(candidate, { recursive: true, force: true })
    },
  }
}
