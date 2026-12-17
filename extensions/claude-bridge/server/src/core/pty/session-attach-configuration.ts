import type WS from 'ws'
import type { PtySession, SessionConfig } from '../types/pty'
import { engineDriver } from './engine-drivers'
import { beginConfiguration } from './session-configuration-gate'
import { sendActionError } from './session-error'
import type { ConfigMailbox, ConfigResult } from './session-ws-opening'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-attach-configuration')

/** Configuration belongs to the next turn, never admission to a live stream.
 * A socket owns its retries; a replacement socket inherits the input gate. */
export function synchronizeAttachedSession(options: {
  session: PtySession
  ws: WS
  mailbox: ConfigMailbox
  config: Partial<ConfigResult> & { configPending?: true; configOnAttach?: true }
  permission?: SessionConfig['workspacePermission']
  owns(): boolean
}): void {
  const { session, ws, mailbox, owns } = options
  const ready = beginConfiguration(session)
  let retry: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let warned = false
  const stop = () => {
    stopped = true
    clearTimeout(retry)
    ws.off('close', stop)
  }
  ws.once('close', stop)
  const active = () => !stopped && owns()
  const attempt = async (config: typeof options.config): Promise<void> => {
    try {
      const result = await mailbox.forAttach(ws, config)
      if (!active()) return stop()
      if (result.hookSyncFailed) throw new Error('Workspace synchronization failed')
      const driver = engineDriver(session.engine ?? 'claude')
      await driver.userConfiguration?.verifyAttach?.(session, result)
      if (!active()) return stop()
      await driver.reattach?.(session, result)
      if (!active()) return stop()
      if (session.launchConfig) {
        Object.assign(session.launchConfig, result)
        if (options.permission) {
          session.launchConfig.workspacePermission = options.permission
          session.agentInput?.setWorkspacePermission?.(options.permission)
        }
      }
      stop()
      ready()
    } catch {
      if (!active()) return stop()
      if (!warned) {
        warned = true
        sendActionError(
          ws,
          'Workspace synchronization failed. The current turn continues; new messages wait while Bridge retries automatically.',
        )
      }
      retry = setTimeout(() => void attempt({ configPending: true, configOnAttach: true }), 5_000)
      retry.unref()
    }
  }
  void attempt(options.config)
}
