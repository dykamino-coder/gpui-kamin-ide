import { forgetToolRules } from '../hooks/antigravity-rules'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { registerAntigravityHooks, type prepareAntigravityHooks } from '../hooks/antigravity-hooks'
import type { PtySession } from '../types/pty'
import { noteSyncedInstructionsUpdated } from './instruction-note'

export const nativeReloadPending = new WeakSet<PtySession>()

export function walk(dir: string, visit: (file: string, relative: string) => void, prefix = ''): void {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(file, visit, relative)
    else if (entry.isFile()) visit(file, relative)
  }
}

export function applyGeneration(
  session: PtySession,
  prepared: { workspace: string; stage: string; hooks: ReturnType<typeof prepareAntigravityHooks> },
  publication: { fingerprint?: string; cleanup: string[] },
): boolean {
  const { settingsDir } = session
  const hash = crypto.createHash('sha256')
  walk(prepared.workspace, (file, relative) => hash.update(JSON.stringify([relative, fs.readFileSync(file, 'utf8')])))
  hash.update(JSON.stringify([...prepared.hooks.sourceByMatcher.entries()]))
  const fingerprint = (publication.fingerprint ??= hash.digest('hex'))
  const pointer = path.join(settingsDir, '.agents')
  const revisionFile = path.join(pointer, '.bridge-config-revision')
  const previousGeneration = fs.existsSync(pointer) ? path.dirname(fs.realpathSync(pointer)) : undefined
  const aliases: { file: string; backup?: string }[] = []
  let published = false
  const cleanup = () => {
    while (publication.cleanup.length) {
      fs.rmSync(publication.cleanup[0]!, { recursive: true, force: true })
      publication.cleanup.shift()
    }
  }
  try {
    if (fs.existsSync(revisionFile) && fs.readFileSync(revisionFile, 'utf8') === fingerprint) {
      cleanup()
      registerAntigravityHooks(session, prepared.hooks)
      return false
    }
    const mcp = path.join(pointer, 'mcp_config.json')
    if (fs.existsSync(mcp)) fs.copyFileSync(mcp, path.join(prepared.workspace, 'mcp_config.json'))
    fs.writeFileSync(path.join(prepared.workspace, '.bridge-config-revision'), fingerprint)
    // Stable aliases all resolve through one generation pointer. The account's
    // shared home contains only the fixed authenticated relay, never these assets.
    for (const [alias, target] of [
      ['GEMINI.md', 'GEMINI.md'],
      ['.bridge-agy-plugins', 'plugins'],
    ]) {
      const file = path.join(settingsDir, alias!)
      const exists =
        fs.existsSync(file) ||
        (fs.existsSync(path.dirname(file)) &&
          (() => {
            try {
              return fs.lstatSync(file).isSymbolicLink()
            } catch {
              return false
            }
          })())
      if (!exists || !fs.lstatSync(file).isSymbolicLink()) {
        const backup = exists ? path.join(prepared.stage, `previous-${alias}`) : undefined
        if (backup) fs.renameSync(file, backup)
        aliases.push({ file, backup })
        fs.symlinkSync(
          path.join(pointer, target!),
          file,
          target === 'plugins' ? (process.platform === 'win32' ? 'junction' : 'dir') : 'file',
        )
      }
    }
    const nextPointer = path.join(prepared.stage, 'pointer')
    if (!fs.existsSync(nextPointer))
      fs.symlinkSync(prepared.workspace, nextPointer, process.platform === 'win32' ? 'junction' : 'dir')
    const legacy = path.join(prepared.stage, 'previous')
    const needsBackup =
      fs.existsSync(pointer) && (!fs.lstatSync(pointer).isSymbolicLink() || process.platform === 'win32')
    if (needsBackup) fs.renameSync(pointer, legacy)
    try {
      fs.renameSync(nextPointer, pointer)
    } catch (error) {
      if (needsBackup) fs.renameSync(legacy, pointer)
      throw error
    }
    forgetToolRules(settingsDir)
    published = true
    // Publication creates reload debt before hooks or reclamation can fail.
    if (session.state === 'running') {
      nativeReloadPending.add(session)
      noteSyncedInstructionsUpdated(session)
    }
    // Only reclaim a generation created directly inside this session's directory.
    if (
      previousGeneration &&
      path.dirname(previousGeneration) === settingsDir &&
      path.basename(previousGeneration).startsWith('.agy-config-') &&
      previousGeneration !== prepared.stage
    )
      publication.cleanup.push(previousGeneration)
    publication.cleanup.push(legacy)
    for (const alias of aliases) if (alias.backup) publication.cleanup.push(alias.backup)
    cleanup()
    registerAntigravityHooks(session, prepared.hooks)
    return true
  } finally {
    if (!published)
      for (const alias of aliases.reverse()) {
        fs.rmSync(alias.file, { recursive: true, force: true })
        if (alias.backup) fs.renameSync(alias.backup, alias.file)
      }
    // The accepted snapshot belongs to its owner until dispose succeeds.
  }
}
