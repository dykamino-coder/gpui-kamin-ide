// ============================================================================
// Per-token Sync API — stores user-level and project-level files for sessions
// ============================================================================

import path from 'node:path'
import { Hono, type Context } from 'hono'
import type { SyncProjectData, SyncUserData } from '@kamin/bridge-contracts/sync-types'
import { requireOwnedToken } from './access'
import { publish } from './publish'
import { publishedFile, publishedStatus, publishedTree } from './published-files'
import { readSnapshot, type Upload } from './request-body'
import { readSkillsReloadTelemetry } from './skills-reload-telemetry'
import { writeProjectFiles, writeUserFiles } from './snapshot-files'
import { prepareSyncStorage } from './storage'
import { errorText } from '@kamin/bridge-contracts/error-text'

const isProjectPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 4_096

/** Both uploads: the snapshot in the body, or the refusal to send. */
async function upload<T>(
  c: Context,
  publishBody: (sent: Upload<T>) => Promise<Response> | Response,
): Promise<Response> {
  let body: Upload<T>
  try {
    body = await readSnapshot<T>(c)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Invalid JSON body'
    return c.json({ error: message }, message.includes('too large') ? 413 : 400)
  }
  return publishBody(body)
}

export function createSyncRoutes(): Hono {
  const basePath = prepareSyncStorage()
  const api = new Hono()

  /** Every route answers the owner of the files only; `owner` is the hash of the token. */
  const owned = (answer: (c: Context, owner: string) => Promise<Response> | Response) => async (c: Context) =>
    (await requireOwnedToken(c)) ?? answer(c, c.req.param('tokenId')!)

  // Bounded, process-local evidence only; no raw skills, paths, tokens or text.
  api.get(
    '/api/sync/:tokenId/reload-diagnostics',
    owned((c, owner) => {
      c.header('Cache-Control', 'no-store')
      return c.json({ events: readSkillsReloadTelemetry(owner) })
    }),
  )

  api.post(
    '/api/sync/:tokenId/user',
    owned((c, owner) => upload<SyncUserData>(c, (sent) => publish(c, owner, undefined, sent, writeUserFiles))),
  )

  api.post(
    '/api/sync/:tokenId/project',
    owned((c, owner) =>
      upload<SyncProjectData>(c, (sent) => {
        const project = sent.body.projectPath
        if (!isProjectPath(project)) return c.json({ error: 'Missing projectPath' }, 400)
        return publish(c, owner, project, sent, writeProjectFiles)
      }),
    ),
  )

  // Asked before a large upload: `ok` when content of this digest is what is
  // published, applied as the upload itself would be; otherwise it has to be sent.
  api.post(
    '/api/sync/:tokenId/published',
    owned(async (c, owner) => {
      const asked = (await c.req.json().catch(() => null)) as { digest?: unknown; projectPath?: unknown } | null
      if (typeof asked?.digest !== 'string') return c.json({ error: 'Missing digest' }, 400)
      const { digest, projectPath } = asked
      if (projectPath === undefined) return publish(c, owner, undefined, { digest }, writeUserFiles)
      if (!isProjectPath(projectPath)) return c.json({ error: 'Missing projectPath' }, 400)
      return publish(c, owner, projectPath, { digest }, writeProjectFiles)
    }),
  )

  api.get(
    '/api/sync/:tokenId/status',
    owned(async (c, owner) => c.json(await publishedStatus(owner))),
  )

  // The absolute base path and the tree of files (name, size, children).
  api.get(
    '/api/sync/:tokenId/tree',
    owned(async (c, owner) => c.json({ tokenId: owner, basePath, ...(await publishedTree(owner)) })),
  )

  // The text of one synced file by its absolute path; nothing outside the owner's files.
  api.get(
    '/api/sync/:tokenId/file',
    owned(async (c, owner) => {
      const file = c.req.query('path')
      if (!file) return c.json({ error: 'Missing path query' }, 400)
      try {
        const found = await publishedFile(owner, path.resolve(file))
        if (!found) return c.json({ error: 'Path outside sync sandbox' }, 403)
        if (found === 'directory') return c.json({ error: 'Is a directory' }, 400)
        return c.json(found)
      } catch (err) {
        return c.json({ error: errorText(err) }, 404)
      }
    }),
  )

  return api
}
