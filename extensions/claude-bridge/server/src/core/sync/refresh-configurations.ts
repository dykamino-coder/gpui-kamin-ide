// ============================================================================
// Sync API — apply a committed user/project upload to the live sessions of its
// token: refresh each engine's configuration and queue the skills reload.
// ============================================================================

import type { PtySession } from '../types/pty'
import { getAllSessions } from '../pty/session-core'
import { requestMaintenanceSubmission } from '../pty/session-input-coordinator'
import { withSyncSnapshotLock } from './lock'
import { pluginReloadPending, pluginReloadReceipt } from '../pty/session-plugin-change'
import { engineDriver } from '../pty/engine-drivers'
import { sendToClient } from '../pty/session-io'
import type { configurationTransaction } from './configuration-transaction'
import type { SkillsReloadContext } from './skills-reload-telemetry'

/** A session whose CLI may already hold the previous skills: a running one,
 *  and one still starting, whose CLI can have read the skills before this
 *  upload (every session restored or resumed before its client's first sync
 *  after a reconnect or a server replacement). The coordinator holds the
 *  reload until the CLI runs and its prompt is ready. */
function reloadable(session: PtySession): boolean {
  return session.state === 'running' || session.state === 'starting'
}
// What each session's configuration was last refreshed from. The same content
// again changes nothing in it, and rewriting it held up every other chat.
const refreshed = new WeakMap<PtySession, string>()

/** Called while the authenticated upload still owns the snapshot lock. */
export function refreshUserConfigurations(
  tokenHash: string,
  projectPath: string | undefined,
  telemetry: SkillsReloadContext | undefined,
  { revision }: Pick<Awaited<ReturnType<typeof configurationTransaction>>, 'revision'>,
  sessions: Iterable<PtySession> = getAllSessions(),
): void {
  for (const session of sessions) {
    if (session.bearerHash !== tokenHash || (projectPath && session.cwd !== projectPath)) continue
    const capability = engineDriver(session.engine ?? 'claude').userConfiguration
    if (!capability) continue
    try {
      // An engine refuses content by throwing while it prepares or takes it.
      const reloaded = pluginReloadReceipt(session)
      const idle = capability.applyAtIdle && session.state === 'running' && capability.reloadSkillsCommand
      if (idle) {
        const prepared = capability.prepare?.(session, revision(session.cwd))
        if (capability.prepare && !prepared) continue
        requestMaintenanceSubmission(
          session,
          'reload-skills',
          idle,
          telemetry,
          false,
          () => {
            try {
              const changed = (prepared ? prepared.apply() : capability.refresh(session)) !== false
              if (!changed) reloaded?.()
              return changed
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
          () => {
            prepared?.submitted?.()
            reloaded?.()
          },
        )
        if (prepared) prepared.activate()
        else capability.invalidate?.(session)
        continue
      }
      const content = revision(session.cwd)
      if (content !== undefined && refreshed.get(session) === content) continue
      const changed = capability.refresh(session)
      reloaded?.()
      if (content !== undefined) refreshed.set(session, content)
      if (reloadable(session) && capability.reloadSkillsCommand && (changed || telemetry?.changed))
        requestMaintenanceSubmission(session, 'reload-skills', capability.reloadSkillsCommand, telemetry, true)
    } catch (error) {
      if (capability.retainOnRefreshFailure) {
        if (reloadable(session) && capability.reloadSkillsCommand && telemetry?.changed)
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

/** An upload between copying the workspace and registering the process could
 *  not queue its reload. Take the current snapshot for that chat alone. */
export async function refreshMissedPlugins(session: PtySession) {
  const owner = session.bearerHash
  if (owner && pluginReloadPending(session))
    await withSyncSnapshotLock(owner, () => {
      if (reloadable(session) && pluginReloadPending(session))
        refreshUserConfigurations(owner, undefined, undefined, { revision: () => undefined }, [session])
    })
  return session
}
