// Publishing an upload: its files are written beside the published tree, every
// engine checks them, and only then do they take its place.
import crypto from 'node:crypto'
import type { Context } from 'hono'
import { debugLog, warnLog } from '../logging'
import { getAllSessions } from '../pty/session-core'
import { sendToClient } from '../pty/session-io'
import type { SyncProjectData, SyncUserData } from '../types/pty'
import { configurationTransaction } from './configuration-transaction'
import { withSyncSnapshotLock } from './lock'
import { refreshUserConfigurations } from './refresh-configurations'
import { recordSkillsSnapshot } from './skills-reload-telemetry'
import type { SkillsSnapshotUpdate } from './snapshot-files'

/** Identity of an upload's content: the same body onto the tree it built is not written again. */
function uploadDigest(body: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex')
}

/** The skills of an upload that is not written again: present as sent, unchanged. */
function unchangedSkills(incoming: Record<string, string> | undefined): SkillsSnapshotUpdate {
  return { present: incoming !== undefined, changed: false, count: Object.keys(incoming ?? {}).length }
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

/** `projectPath` is absent for the user's own files. */
export function publish<T extends SyncUserData | SyncProjectData>(
  c: Context,
  owner: string,
  projectPath: string | undefined,
  body: T,
  write: (root: string, body: T, previousSkills: string) => Promise<SkillsSnapshotUpdate>,
): Promise<Response> {
  return withSyncSnapshotLock(owner, async () => {
    const scope = projectPath === undefined ? 'user' : 'project'
    const transaction = await configurationTransaction(owner, projectPath, uploadDigest(body), body)
    try {
      const skills = transaction.unchanged
        ? unchangedSkills(body.skills)
        : await write(transaction.directory, body, transaction.previousSkills)
      await transaction.commit()
      debugLog('[sync] Published', { tokenId: owner, scope, project: projectPath, unchanged: transaction.unchanged })
      const telemetry = skills.present
        ? recordSkillsSnapshot(owner, scope, projectPath, body.skills!, skills.changed)
        : undefined
      refreshUserConfigurations(owner, projectPath, telemetry, transaction)
      const { configurationErrors } = transaction
      return c.json({ ok: true, ...(configurationErrors.length ? { configurationErrors } : {}) })
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      warnLog('[sync] Failed to publish', { tokenId: owner, scope, error: reason })
      reportConfigurationError(owner, reason, projectPath)
      return c.json({ error: 'Sync failed', details: reason }, 500)
    } finally {
      transaction.dispose()
    }
  })
}
