import type { PtySession } from '../types/pty'
import { engineOrLegacy } from '../engine/engines'
import type { SettingsOutcome } from './engine-driver'
import { engineDriver } from './engine-drivers'
import { sendToClient } from './session-io'
import { settlePlanApproval } from './plan-approval'
export interface PermissionModeHost {
  isCurrent(): boolean
  restart(): Promise<void>
}
export interface PermissionModes {
  list(
    session: PtySession,
    reason?: string,
  ): { available: readonly string[]; selected?: string; requested?: string; reason?: string } | undefined
  change(session: PtySession, mode: unknown, host: PermissionModeHost): Promise<SettingsOutcome>
  /** Tells the chat, which keeps a refused pick, when to send it again. */
  offerAgain?(session: PtySession, mode: unknown, host: PermissionModeHost): Promise<void>
}
export async function changePermissionMode(
  session: PtySession,
  mode: unknown,
  host: PermissionModeHost,
): Promise<void> {
  const modes = engineDriver(engineOrLegacy(session.engine)).permissionModes
  const publish = (reason?: string) => {
    const state = modes?.list(session, reason)
    if (state) sendToClient(session.ws, { type: 'session:claude-permissions', sessionId: session.id, ...state })
  }
  if (!modes || !modes.list(session)) {
    sendToClient(session.ws, {
      type: 'session:claude-permissions',
      sessionId: session.id,
      available: [],
      reason: 'This engine has no permission modes to change from the chat.',
    })
    return
  }
  if (
    typeof mode === 'string' &&
    mode !== 'plan' &&
    settlePlanApproval(session, { action: 'accept', content: { mode } })
  ) {
    publish()
    return
  }
  const outcome = await modes.change(session, mode, host)
  if (outcome.kind === 'refused') {
    publish(outcome.reason)
    void modes.offerAgain?.(session, mode, host)
    return
  }
  if (outcome.kind === 'restart') await host.restart()
}
