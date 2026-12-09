// ============================================================================
// Per-token Sync API — stores user-level and project-level files for sessions
// ============================================================================

import { Hono } from 'hono'
import crypto from 'crypto'
import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { debugLog, warnLog } from '../logging'
import type { SyncUserData, SyncProjectData } from '../pty/types'
import { getAllSessions } from '../pty/session-core'
import { requestMaintenanceSubmission } from '../pty/session-input-coordinator'
import { engineDriver } from '../pty/engine-drivers'
import { resolveToken } from '../auth/tokens'
import { withProjectSyncLock, withUserSyncLock } from './lock'
import {
  getProjectSyncDir,
  getUserSyncDir,
  publishedProjects,
  publishedFileRoot,
  prepareSyncStorage,
  resolveSyncBase,
} from './storage'

export { getProjectSyncDir, getUserSyncDir } from './storage'
import { writePluginModuleTree } from './plugin-modules'
import { readSkillsReloadTelemetry, recordSkillsSnapshot } from './skills-reload-telemetry'
import { configurationTransaction } from './configuration-transaction'
import { SYNC_MAX_BODY_BYTES, SYNC_MAX_NODES } from '../../shared/component-limits'
import { sendToClient } from '../pty/session-io'
import type { SkillsReloadContext } from './skills-reload-telemetry'

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TOKEN_HASH_RE = /^[a-f0-9]{16}$/
// Shared with the publishing client, which keeps every body within them.
const MAX_SYNC_BODY_BYTES = SYNC_MAX_BODY_BYTES
const MAX_SYNC_STRING_BYTES = 1024 * 1024
const MAX_SYNC_NODES = SYNC_MAX_NODES

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** First 16 chars of sha256(token) — deterministic, safe for dir names */
export function tokenHash(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16)
}

async function requireOwnedToken(c: import('hono').Context): Promise<Response | null> {
  const hash = c.req.param('tokenId')
  if (!hash || !TOKEN_HASH_RE.test(hash)) return c.json({ error: 'Invalid tokenId' }, 400)
  const auth = c.req.header('Authorization') || ''
  const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (!bearer) {
    warnLog('[sync] Rejected unauthenticated request', {
      tokenId: hash,
      method: c.req.method,
      path: c.req.path,
      reason: 'missing_bearer',
    })
    return c.json({ error: 'Unauthorized' }, 401)
  }
  if (!(await resolveToken(bearer))) {
    warnLog('[sync] Rejected unauthenticated request', {
      tokenId: hash,
      method: c.req.method,
      path: c.req.path,
      reason: 'unknown_bearer',
    })
    return c.json({ error: 'Unauthorized' }, 401)
  }
  if (tokenHash(bearer) !== hash) {
    warnLog('[sync] Rejected request for a different token owner', {
      tokenId: hash,
      method: c.req.method,
      path: c.req.path,
    })
    return c.json({ error: 'Forbidden' }, 403)
  }
  return null
}

async function readJsonBodyLimited<T>(c: import('hono').Context): Promise<T> {
  const declared = Number(c.req.header('Content-Length') || 0)
  if (Number.isFinite(declared) && declared > MAX_SYNC_BODY_BYTES) throw new Error('Sync payload too large')
  const stream = c.req.raw.body
  if (!stream) throw new Error('Invalid JSON body')
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_SYNC_BODY_BYTES) {
      await reader.cancel()
      throw new Error('Sync payload too large')
    }
    chunks.push(value)
  }
  const merged = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder().decode(merged))
  } catch {
    throw new Error('Invalid JSON body')
  }
  validateSnapshotShape(parsed)
  return parsed as T
}

function validateSnapshotShape(root: unknown): void {
  if (!root || typeof root !== 'object' || Array.isArray(root)) throw new Error('Invalid sync snapshot')
  const stack: Array<{ value: unknown; depth: number }> = [{ value: root, depth: 0 }]
  let nodes = 0
  while (stack.length > 0) {
    const { value, depth } = stack.pop()!
    if (++nodes > MAX_SYNC_NODES || depth > 20) throw new Error('Sync snapshot is too complex')
    if (typeof value === 'string') {
      if (Buffer.byteLength(value, 'utf-8') > MAX_SYNC_STRING_BYTES)
        throw new Error('Sync snapshot contains an oversized value')
      continue
    }
    if (!value || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      for (const child of value) stack.push({ value: child, depth: depth + 1 })
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (Buffer.byteLength(key, 'utf-8') > 4_096) throw new Error('Sync snapshot contains an oversized key')
        stack.push({ value: child, depth: depth + 1 })
      }
    }
  }
}

/** Write a Record<relativePath, content> into a directory. Async so the sync
 *  upload handler (fires on every client poll) doesn't block the event loop on
 *  a recursive mkdir+write over the whole skills/agents/commands tree. */
async function writeFileMap(baseDir: string, files: Record<string, string>): Promise<void> {
  // A sync payload is a complete snapshot, not an additive patch. Removing the
  // old tree first is what makes disable/uninstall/delete visible instead of
  // leaving stale components discoverable forever.
  await fsp.rm(baseDir, { recursive: true, force: true })
  for (const [relPath, content] of Object.entries(files)) {
    if (typeof content !== 'string' || !relPath || relPath.includes('\\')) continue
    const fullPath = path.resolve(baseDir, relPath)
    const relative = path.relative(path.resolve(baseDir), fullPath)
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue
    await fsp.mkdir(path.dirname(fullPath), { recursive: true })
    await fsp.writeFile(fullPath, content, 'utf-8')
  }
}

function safePluginDirName(pluginId: string): string {
  const slug = pluginId.replace(/[^a-zA-Z0-9_.-]/g, '-') || 'plugin'
  return `${slug}-${crypto.createHash('sha256').update(pluginId).digest('hex').slice(0, 8)}`
}

async function writePluginSnapshots(userDir: string, plugins: SyncUserData['plugins']): Promise<void> {
  const pluginsDir = path.join(userDir, 'plugins')
  await fsp.rm(pluginsDir, { recursive: true, force: true })
  await fsp.mkdir(pluginsDir, { recursive: true })

  const index: Array<{ id: string; dirName: string; sourceRoot: string; hooks: Record<string, unknown> }> = []
  for (const [pluginId, plugin] of Object.entries(plugins ?? {})) {
    if (!plugin || plugin.id !== pluginId || typeof plugin.name !== 'string') continue
    const dirName = safePluginDirName(pluginId)
    const root = path.join(pluginsDir, dirName)
    await fsp.mkdir(path.join(root, '.claude-plugin'), { recursive: true })
    await fsp.writeFile(
      path.join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ ...plugin.manifest, name: plugin.name }, null, 2),
      'utf-8',
    )
    const modules = await writePluginModuleTree(root, plugin)
    if (modules.length > 0) debugLog('[sync] Plugin hooks modules synced', { plugin: pluginId, modules })
    await writeFileMap(path.join(root, 'skills'), plugin.skills ?? {})
    await writeFileMap(path.join(root, 'rules'), plugin.rules ?? {})
    await writeFileMap(path.join(root, 'agents'), plugin.agents ?? {})
    await writeFileMap(path.join(root, 'commands'), plugin.commands ?? {})
    await fsp.writeFile(
      path.join(root, '.bridge-component-sources.json'),
      JSON.stringify(plugin.componentSources ?? {}),
      'utf-8',
    )
    await writeFileMap(path.join(root, 'workflows'), plugin.workflows ?? {})
    await writeFileMap(path.join(root, 'output-styles'), plugin.outputStyles ?? {})
    await writeFileMap(path.join(root, 'themes'), plugin.themes ?? {})
    if (plugin.settings) await fsp.writeFile(path.join(root, 'settings.json'), plugin.settings, 'utf-8')
    index.push({ id: pluginId, dirName, sourceRoot: plugin.sourceRoot, hooks: plugin.hooks ?? {} })
  }
  await fsp.writeFile(path.join(userDir, 'plugins.json'), JSON.stringify(index, null, 2), 'utf-8')
}

/** Compare an incoming {relPath: content} map against what's already on disk —
 *  used to skip the /reload-skills injection when a sync upload didn't actually
 *  change anything (the client re-uploads on a poll, so most uploads are no-ops). */
async function fileMapEqual(dir: string, incoming: Record<string, string>): Promise<boolean> {
  const current = await readFileMap(dir)
  const ck = Object.keys(current),
    ik = Object.keys(incoming)
  if (ck.length !== ik.length) return false
  for (const k of ik) if (current[k] !== incoming[k]) return false
  return true
}

export interface SkillsSnapshotUpdate {
  present: boolean
  changed: boolean
  count: number
}

/** Apply the skills wire contract without weakening partial-client compatibility:
 * omission keeps the previous snapshot; any present map, including {}, replaces it. */
export async function syncSkillsSnapshot(
  skillsDir: string,
  incoming: Record<string, string> | undefined,
): Promise<SkillsSnapshotUpdate> {
  if (incoming === undefined) return { present: false, changed: false, count: 0 }
  const changed = !(await fileMapEqual(skillsDir, incoming))
  if (changed) await writeFileMap(skillsDir, incoming)
  return { present: true, changed, count: Object.keys(incoming).length }
}

/** Identity of an upload's content: the same body onto the tree it built is not written again. */
function uploadDigest(body: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

/** The skills of an upload that is not written again: present as sent, unchanged. */
function unchangedSkills(incoming: Record<string, string> | undefined): SkillsSnapshotUpdate {
  return { present: incoming !== undefined, changed: false, count: Object.keys(incoming ?? {}).length }
}

/** Called while the authenticated upload still owns the snapshot lock. */
function refreshUserConfigurations(tokenHash: string, projectPath?: string, telemetry?: SkillsReloadContext): void {
  for (const session of getAllSessions()) {
    if (session.bearerHash !== tokenHash || (projectPath && session.cwd !== projectPath)) continue
    const capability = engineDriver(session.engine ?? 'claude').userConfiguration
    if (!capability) continue
    try {
      capability.validate?.(tokenHash, session.cwd, {
        user: getUserSyncDir(tokenHash),
        project: session.cwd ? getProjectSyncDir(tokenHash, session.cwd) : undefined,
      })
      if (capability.applyAtIdle && session.state === 'running' && capability.reloadSkillsCommand) {
        const prepared = capability.prepare?.(session)
        requestMaintenanceSubmission(
          session,
          'reload-skills',
          capability.reloadSkillsCommand,
          telemetry,
          false,
          () => {
            try {
              return (prepared ? prepared.apply() : capability.refresh(session)) !== false
            } catch (error) {
              if (session.ws)
                sendToClient(session.ws, {
                  type: 'session:error',
                  error: `Configuration was not applied; retrying at idle: ${String(error)}`,
                  fatal: false,
                })
              throw error
            }
          },
          prepared?.dispose,
          prepared?.submitted,
        )
        if (prepared) prepared.activate()
        else capability.invalidate?.(session)
        continue
      }
      const changed = capability.refresh(session)
      if (session.state === 'running' && capability.reloadSkillsCommand && (changed || telemetry?.changed))
        requestMaintenanceSubmission(session, 'reload-skills', capability.reloadSkillsCommand, telemetry, true)
    } catch (error) {
      if (capability.retainOnRefreshFailure) {
        if (session.state === 'running' && capability.reloadSkillsCommand && telemetry?.changed)
          requestMaintenanceSubmission(session, 'reload-skills', capability.reloadSkillsCommand, telemetry, false)
      } else if (session.ws)
        sendToClient(session.ws, {
          type: 'session:error',
          error: `Configuration rejected; previous snapshot retained: ${String(error)}`,
          fatal: false,
        })
    }
  }
}

function reportConfigurationError(tokenHash: string, reason: string, projectPath?: string): void {
  for (const session of getAllSessions())
    if (session.bearerHash === tokenHash && (!projectPath || session.cwd === projectPath) && session.ws)
      sendToClient(session.ws, {
        type: 'session:error',
        error: `Configuration rejected; previous snapshot retained: ${reason}`,
        fatal: false,
      })
}

/** Read all files recursively from a directory into a Record<relativePath,
 *  content>. Async: this recursive walk runs on every upload (via fileMapEqual)
 *  and on every GET /status — a sync readdir+readFile over the whole tree stalled
 *  the event loop. A missing dir just yields an empty map (readdir throws). */
async function readFileMap(baseDir: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await walk(path.join(dir, entry.name), rel)
      } else if (entry.isFile()) {
        try {
          result[rel] = await fsp.readFile(path.join(dir, entry.name), 'utf-8')
        } catch {
          /* unreadable file — skip */
        }
      }
    }
  }
  await walk(baseDir, '')
  return result
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export function createSyncRoutes(): Hono {
  const syncBase = prepareSyncStorage()
  const api = new Hono()

  // Bounded, process-local evidence only; no raw skills, paths, tokens or text.
  api.get('/api/sync/:tokenId/reload-diagnostics', async (c) => {
    const authError = await requireOwnedToken(c)
    if (authError) return authError
    c.header('Cache-Control', 'no-store')
    return c.json({ events: readSkillsReloadTelemetry(c.req.param('tokenId')) })
  })

  // POST /api/sync/:tokenId/user — upload user-level files
  api.post('/api/sync/:tokenId/user', async (c) => {
    const tokenId = c.req.param('tokenId')
    const authError = await requireOwnedToken(c)
    if (authError) return authError

    let body: SyncUserData
    try {
      body = await readJsonBodyLimited<SyncUserData>(c)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid JSON body'
      return c.json({ error: message }, message.includes('too large') ? 413 : 400)
    }

    const hash = tokenId // tokenId is already the hash from the client host

    return withUserSyncLock(hash, async () => {
      const transaction = await configurationTransaction(hash, undefined, uploadDigest(body))
      const userDir = transaction.directory
      try {
        let skillsUpdate = unchangedSkills(body.skills)
        if (!transaction.unchanged) {
          if (body.toolHookPlugins !== undefined) {
            await fsp.mkdir(userDir, { recursive: true })
            await fsp.writeFile(
              path.join(userDir, 'codex-tool-hooks.json'),
              JSON.stringify(body.toolHookPlugins),
              'utf8',
            )
          }
          skillsUpdate = await syncSkillsSnapshot(path.join(userDir, 'skills'), body.skills)
          if (body.rules !== undefined) await writeFileMap(path.join(userDir, 'rules'), body.rules)

          // Write agents
          await writeFileMap(path.join(userDir, 'agents'), body.agents ?? {})
          debugLog('[sync] User agents synced', { tokenId: hash, count: Object.keys(body.agents ?? {}).length })

          // Write commands (custom slash commands)
          await writeFileMap(path.join(userDir, 'commands'), body.commands ?? {})
          debugLog('[sync] User commands synced', { tokenId: hash, count: Object.keys(body.commands ?? {}).length })

          // Namespaced plugin proxy roots + hook metadata. Executables are not
          // materialised here; the host-side harness owns their processes.
          await writePluginSnapshots(userDir, body.plugins ?? {})
          debugLog('[sync] User plugins synced', { tokenId: hash, count: Object.keys(body.plugins ?? {}).length })

          // Write settings.json
          await fsp.mkdir(userDir, { recursive: true })
          if (body.settings !== undefined)
            await fsp.writeFile(path.join(userDir, 'settings.json'), body.settings, 'utf-8')
          else await fsp.rm(path.join(userDir, 'settings.json'), { force: true })
          debugLog('[sync] User settings.json synced', { tokenId: hash, present: body.settings !== undefined })

          // Write CLAUDE.md
          if (body.claudeMd !== undefined) await fsp.writeFile(path.join(userDir, 'CLAUDE.md'), body.claudeMd, 'utf-8')
          else await fsp.rm(path.join(userDir, 'CLAUDE.md'), { force: true })
          debugLog('[sync] User CLAUDE.md synced', { tokenId: hash, present: body.claudeMd !== undefined })

          // Write AGENTS.md — same present/absent mirroring as CLAUDE.md. Both
          // files are kept; session apply decides which one feeds instructions.
          if (body.agentsMd !== undefined) await fsp.writeFile(path.join(userDir, 'AGENTS.md'), body.agentsMd, 'utf-8')
          else await fsp.rm(path.join(userDir, 'AGENTS.md'), { force: true })
          debugLog('[sync] User AGENTS.md synced', { tokenId: hash, present: body.agentsMd !== undefined })

          await fsp.writeFile(
            path.join(userDir, '.bridge-component-sources.json'),
            JSON.stringify(body.componentSources ?? {}),
            'utf-8',
          )
        }
        await transaction.commit()
        const telemetry = skillsUpdate.present
          ? recordSkillsSnapshot(hash, 'user', undefined, body.skills!, skillsUpdate.changed)
          : undefined
        refreshUserConfigurations(hash, undefined, telemetry)
        return c.json({
          ok: true,
          ...(transaction.configurationErrors.length ? { configurationErrors: transaction.configurationErrors } : {}),
        })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        warnLog('[sync] Failed to sync user data', { tokenId: hash, error: errMsg })
        reportConfigurationError(hash, errMsg)
        return c.json({ error: 'Sync failed', details: errMsg }, 500)
      } finally {
        transaction.dispose()
      }
    })
  })

  // POST /api/sync/:tokenId/project — upload project-level files
  api.post('/api/sync/:tokenId/project', async (c) => {
    const tokenId = c.req.param('tokenId')
    const authError = await requireOwnedToken(c)
    if (authError) return authError

    let body: SyncProjectData
    try {
      body = await readJsonBodyLimited<SyncProjectData>(c)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid JSON body'
      return c.json({ error: message }, message.includes('too large') ? 413 : 400)
    }

    if (typeof body.projectPath !== 'string' || !body.projectPath || body.projectPath.length > 4_096) {
      return c.json({ error: 'Missing projectPath' }, 400)
    }

    const hash = tokenId

    return withProjectSyncLock(hash, body.projectPath, async () => {
      const transaction = await configurationTransaction(hash, body.projectPath, uploadDigest(body))
      const projDir = transaction.directory
      try {
        let skillsUpdate = unchangedSkills(body.skills)
        if (!transaction.unchanged) {
          await fsp.mkdir(projDir, { recursive: true })

          if (body.toolHookPlugins !== undefined) {
            await fsp.mkdir(projDir, { recursive: true })
            await fsp.writeFile(
              path.join(projDir, 'codex-tool-hooks.json'),
              JSON.stringify(body.toolHookPlugins),
              'utf8',
            )
          }
          await writePluginSnapshots(projDir, body.plugins ?? {})
          skillsUpdate = await syncSkillsSnapshot(path.join(projDir, 'skills'), body.skills)

          // Write rules
          await writeFileMap(path.join(projDir, 'rules'), body.rules ?? {})
          debugLog('[sync] Project rules synced', {
            tokenId: hash,
            project: body.projectPath,
            count: Object.keys(body.rules ?? {}).length,
          })

          // Write agents
          await writeFileMap(path.join(projDir, 'agents'), body.agents ?? {})
          debugLog('[sync] Project agents synced', {
            tokenId: hash,
            project: body.projectPath,
            count: Object.keys(body.agents ?? {}).length,
          })

          // Write commands
          await writeFileMap(path.join(projDir, 'commands'), body.commands ?? {})
          debugLog('[sync] Project commands synced', {
            tokenId: hash,
            project: body.projectPath,
            count: Object.keys(body.commands ?? {}).length,
          })

          if (body.settings !== undefined)
            await fsp.writeFile(path.join(projDir, 'settings.json'), body.settings, 'utf-8')
          else await fsp.rm(path.join(projDir, 'settings.json'), { force: true })
          debugLog('[sync] Project settings.json synced', {
            tokenId: hash,
            project: body.projectPath,
            present: body.settings !== undefined,
          })

          // Write root CLAUDE.md
          if (body.claudeMd !== undefined) await fsp.writeFile(path.join(projDir, 'CLAUDE.md'), body.claudeMd, 'utf-8')
          else await fsp.rm(path.join(projDir, 'CLAUDE.md'), { force: true })
          debugLog('[sync] Project CLAUDE.md synced', {
            tokenId: hash,
            project: body.projectPath,
            present: body.claudeMd !== undefined,
          })

          // Write .claude/CLAUDE.md
          if (body.dotClaudeMd !== undefined) {
            const dotClaudeDir = path.join(projDir, '.claude')
            await fsp.mkdir(dotClaudeDir, { recursive: true })
            await fsp.writeFile(path.join(dotClaudeDir, 'CLAUDE.md'), body.dotClaudeMd, 'utf-8')
            debugLog('[sync] Project .claude/CLAUDE.md synced', { tokenId: hash, project: body.projectPath })
          } else await fsp.rm(path.join(projDir, '.claude', 'CLAUDE.md'), { force: true })

          // Write root AGENTS.md and .claude/AGENTS.md beside the CLAUDE.md pair.
          if (body.agentsMd !== undefined) await fsp.writeFile(path.join(projDir, 'AGENTS.md'), body.agentsMd, 'utf-8')
          else await fsp.rm(path.join(projDir, 'AGENTS.md'), { force: true })
          if (body.dotAgentsMd !== undefined) {
            await fsp.mkdir(path.join(projDir, '.claude'), { recursive: true })
            await fsp.writeFile(path.join(projDir, '.claude', 'AGENTS.md'), body.dotAgentsMd, 'utf-8')
          } else await fsp.rm(path.join(projDir, '.claude', 'AGENTS.md'), { force: true })
          debugLog('[sync] Project AGENTS.md synced', {
            tokenId: hash,
            project: body.projectPath,
            present: body.agentsMd !== undefined,
            dotPresent: body.dotAgentsMd !== undefined,
          })

          // Write .claude.json
          if (body.claudeJson !== undefined)
            await fsp.writeFile(path.join(projDir, '.claude.json'), body.claudeJson, 'utf-8')
          else await fsp.rm(path.join(projDir, '.claude.json'), { force: true })
          debugLog('[sync] Project .claude.json synced', {
            tokenId: hash,
            project: body.projectPath,
            present: body.claudeJson !== undefined,
          })

          // Store the projectPath for later lookup
          await fsp.writeFile(path.join(projDir, '_projectPath.txt'), body.projectPath, 'utf-8')

          await fsp.writeFile(
            path.join(projDir, '.bridge-component-sources.json'),
            JSON.stringify(body.componentSources ?? {}),
            'utf-8',
          )
        }
        await transaction.commit()
        const telemetry = skillsUpdate.present
          ? recordSkillsSnapshot(hash, 'project', body.projectPath, body.skills!, skillsUpdate.changed)
          : undefined
        refreshUserConfigurations(hash, body.projectPath, telemetry)
        return c.json({
          ok: true,
          ...(transaction.configurationErrors.length ? { configurationErrors: transaction.configurationErrors } : {}),
        })
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err)
        warnLog('[sync] Failed to sync project data', { tokenId: hash, error: errMsg })
        reportConfigurationError(hash, errMsg, body.projectPath)
        return c.json({ error: 'Sync failed', details: errMsg }, 500)
      } finally {
        transaction.dispose()
      }
    })
  })

  // GET /api/sync/:tokenId/status — what's synced
  api.get('/api/sync/:tokenId/status', async (c) => {
    const tokenId = c.req.param('tokenId')
    const authError = await requireOwnedToken(c)
    if (authError) return authError

    const hash = tokenId
    const userDir = getUserSyncDir(hash)

    const status: {
      user: {
        skills: number
        agents: number
        commands: number
        hasSettings: boolean
        hasClaudeMd: boolean
        hasAgentsMd: boolean
      } | null
      projects: Array<{
        projectPath: string
        skills: number
        rules: number
        agents: number
        commands: number
        hasClaudeMd: boolean
        hasDotClaudeMd: boolean
        hasAgentsMd: boolean
        hasDotAgentsMd: boolean
        hasClaudeJson: boolean
      }>
    } = {
      user: null,
      projects: [],
    }

    // User data status
    if (fs.existsSync(userDir)) {
      const skills = await readFileMap(path.join(userDir, 'skills'))
      const agents = await readFileMap(path.join(userDir, 'agents'))
      const commands = await readFileMap(path.join(userDir, 'commands'))
      status.user = {
        skills: Object.keys(skills).length,
        agents: Object.keys(agents).length,
        commands: Object.keys(commands).length,
        hasSettings: fs.existsSync(path.join(userDir, 'settings.json')),
        hasClaudeMd: fs.existsSync(path.join(userDir, 'CLAUDE.md')),
        hasAgentsMd: fs.existsSync(path.join(userDir, 'AGENTS.md')),
      }
    }

    // Project data status
    for (const { directory: projDir, projectPath } of publishedProjects(hash)) {
      const skills = await readFileMap(path.join(projDir, 'skills'))
      const rules = await readFileMap(path.join(projDir, 'rules'))
      const agents = await readFileMap(path.join(projDir, 'agents'))
      const commands = await readFileMap(path.join(projDir, 'commands'))

      status.projects.push({
        projectPath,
        skills: Object.keys(skills).length,
        rules: Object.keys(rules).length,
        agents: Object.keys(agents).length,
        commands: Object.keys(commands).length,
        hasClaudeMd: fs.existsSync(path.join(projDir, 'CLAUDE.md')),
        hasDotClaudeMd: fs.existsSync(path.join(projDir, '.claude', 'CLAUDE.md')),
        hasAgentsMd: fs.existsSync(path.join(projDir, 'AGENTS.md')),
        hasDotAgentsMd: fs.existsSync(path.join(projDir, '.claude', 'AGENTS.md')),
        hasClaudeJson: fs.existsSync(path.join(projDir, '.claude.json')),
      })
    }

    return c.json(status)
  })

  // GET /api/sync/:tokenId/tree — returns absolute base path + recursive file tree
  // (name + size + children). Used by the UI to show what was actually written.
  api.get('/api/sync/:tokenId/tree', async (c) => {
    const tokenId = c.req.param('tokenId')
    const authError = await requireOwnedToken(c)
    if (authError) return authError
    const hash = tokenId
    const userDir = getUserSyncDir(hash)

    interface Node {
      name: string
      type: 'dir' | 'file'
      size?: number
      children?: Node[]
    }

    function buildTree(dir: string): Node[] {
      if (!fs.existsSync(dir)) return []
      const out: Node[] = []
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
          const full = path.join(dir, entry.name)
          if (entry.isDirectory()) {
            out.push({ name: entry.name, type: 'dir', children: buildTree(full) })
          } else if (entry.isFile()) {
            let size = 0
            try {
              size = fs.statSync(full).size
            } catch {}
            out.push({ name: entry.name, type: 'file', size })
          }
        }
      } catch {}
      return out
    }

    const payload = {
      tokenId: hash,
      basePath: syncBase,
      user: {
        path: userDir,
        exists: fs.existsSync(userDir),
        tree: buildTree(userDir),
      },
      projects: [] as Array<{ projectPath: string; path: string; tree: Node[] }>,
    }

    for (const { directory: projDir, projectPath } of publishedProjects(hash)) {
      payload.projects.push({ projectPath, path: projDir, tree: buildTree(projDir) })
    }

    return c.json(payload)
  })

  // GET /api/sync/:tokenId/file?path=<abs-path-under-sync-base>
  // Returns raw content of a single synced file, with a hard cap so the
  // response never blows up the client. Refuses anything outside syncBase.
  api.get('/api/sync/:tokenId/file', async (c) => {
    const tokenId = c.req.param('tokenId')
    const authError = await requireOwnedToken(c)
    if (authError) return authError
    const q = c.req.query('path')
    if (!q) return c.json({ error: 'Missing path query' }, 400)

    const abs = path.resolve(q)
    // Sandbox: must be inside syncBase and tied to this tokenId
    try {
      const root = publishedFileRoot(tokenId, abs)
      if (!root) return c.json({ error: 'Path outside sync sandbox' }, 403)
      const real = fs.realpathSync(abs)
      const relative = path.relative(fs.realpathSync(root), real)
      const insideRealRoot = relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
      if (!insideRealRoot) return c.json({ error: 'Path outside sync sandbox' }, 403)
      const stat = fs.statSync(real)
      if (stat.isDirectory()) return c.json({ error: 'Is a directory' }, 400)
      const CAP = 512 * 1024 // 512 KB cap for viewer
      const truncated = stat.size > CAP
      const buf = fs.readFileSync(real)
      const content = buf.subarray(0, CAP).toString('utf-8')
      return c.json({
        path: abs,
        size: stat.size,
        truncated,
        content,
      })
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
    }
  })

  return api
}
