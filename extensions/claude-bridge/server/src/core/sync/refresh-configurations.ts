// ============================================================================
// Sync API — apply a committed user/project upload to the live sessions of its
// token: refresh each engine's configuration and queue the skills reload.
// ============================================================================

import type { PtySession } from '../types/pty'
import { getAllSessions } from '../pty/session-core'
import { requestMaintenanceSubmission } from '../pty/session-input-coordinator'
import { engineDriver } from '../pty/engine-drivers'
import { sendToClient } from '../pty/session-io'
import { getProjectSyncDir, getUserSyncDir } from './storage'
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
  { validation, revision }: Pick<Awaited<ReturnType<typeof configurationTransaction>>, 'validation' | 'revision'>,
): void {
  for (const session of getAllSessions()) {
    if (session.bearerHash !== tokenHash || (projectPath && session.cwd !== projectPath)) continue
    const capability = engineDriver(session.engine ?? 'claude').userConfiguration
    if (!capability) continue
    try {
      // prepare() builds a validated generation. Only repeat a rejected
      // check, or run a missing check when there is no validated preparation.
      const verdict = validation(session.engine ?? 'claude', session.cwd)
      const idle = capability.applyAtIdle && session.state === 'running' && capability.reloadSkillsCommand
      if (verdict === 'rejected' || (!verdict && !(idle && capability.prepare)))
        capability.validate?.(tokenHash, session.cwd, {
          user: getUserSyncDir(tokenHash),
          project: session.cwd ? getProjectSyncDir(tokenHash, session.cwd) : undefined,
        })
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
      const content = revision(session.cwd)
      if (content !== undefined && refreshed.get(session) === content) continue
      const changed = capability.refresh(session)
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
