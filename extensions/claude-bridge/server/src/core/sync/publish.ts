// Publishing an upload: its files are written beside the published tree and then
// take its place at once.
import type { Context } from 'hono'
import { debugLog, warnLog } from '../logging'
import { getAllSessions } from '../pty/session-core'
import { sendToClient } from '../pty/session-io'
import type { SyncProjectData, SyncUserData } from '@kamin/bridge-contracts/sync-types'
import { configurationTransaction, repeatedTransaction } from './configuration-transaction'
import { withSyncSnapshotLock } from './lock'
import { preparePluginChange } from './plugin-change'
import { refreshUserConfigurations } from './refresh-configurations'
import type { Upload } from './request-body'
import { recordSkillsSnapshot, repeatSkillsSnapshot } from './skills-reload-telemetry'
import type { SkillsSnapshotUpdate } from './snapshot-files'
import { errorText } from '@kamin/bridge-contracts/error-text'

function reportConfigurationError(tokenHash: string, reason: string, projectPath?: string): void {
  for (const session of getAllSessions())
    if (session.bearerHash === tokenHash && (!projectPath || session.cwd === projectPath) && session.ws)
      sendToClient(session.ws, {
        type: 'session:error',
        error: `Configuration rejected; previous snapshot retained: ${reason}`,
        fatal: false,
      })
}

const openFolders = (tokenHash: string) =>
  getAllSessions().flatMap((session) => (session.bearerHash === tokenHash ? [session.cwd] : []))

/** `projectPath` is absent for the user's own files. An upload without its
 *  `body` names content the client believes is published: it is told when not. */
export function publish<T extends SyncUserData | SyncProjectData>(
  c: Context,
  owner: string,
  projectPath: string | undefined,
  { body, digest }: Omit<Upload<T>, 'body'> & { body?: T },
  write: (root: string, body: T, previousSkills: string) => Promise<SkillsSnapshotUpdate>,
): Promise<Response> {
  return withSyncSnapshotLock(owner, async () => {
    const scope = projectPath === undefined ? 'user' : 'project'
    const transaction = body
      ? await configurationTransaction(owner, projectPath, digest, body)
      : await repeatedTransaction(owner, projectPath, digest)
    if (!transaction) return c.json({ ok: false })
    try {
      const skills =
        transaction.unchanged || !body
          ? undefined
          : await write(transaction.directory, body, transaction.previousSkills)
      const updatePlugins = transaction.unchanged
        ? undefined
        : preparePluginChange(owner, projectPath, transaction.directory)
      await transaction.commit(openFolders(owner), updatePlugins)
      debugLog('[sync] Published', { tokenId: owner, scope, project: projectPath, unchanged: transaction.unchanged })
      const telemetry = skills?.present
        ? recordSkillsSnapshot(owner, scope, projectPath, body!.skills!, skills.changed)
        : body && !body.skills
          ? undefined
          : repeatSkillsSnapshot(owner, scope, projectPath)
      refreshUserConfigurations(owner, projectPath, telemetry, transaction)
      return c.json({ ok: true })
    } catch (err) {
      const reason = errorText(err)
      warnLog('[sync] Failed to publish', { tokenId: owner, scope, error: reason })
      reportConfigurationError(owner, reason, projectPath)
      return c.json({ error: 'Sync failed', details: reason }, 500)
    } finally {
      await transaction.dispose()
    }
  })
}
