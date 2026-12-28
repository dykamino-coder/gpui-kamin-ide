// The permission mode of a running agy: read off its screen, changed by its key.
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'
import { antigravityModeFrame, antigravityPermissionMode } from './antigravity-permission-mode'
import { NativeModeControl } from './native-mode-control'
import { observeEngineMode } from './permission-modes'
import { observeFrames } from './terminal-paint'
import type { TerminalInputScreen } from './terminal-input-screen'
import { AGY_PROMPT_READY } from '../engine/antigravity-cli'
import type { AntigravityChat } from './antigravity-chat'

const controls = new WeakMap<PtySession, NativeModeControl>()

export function controlAntigravityMode(session: PtySession, write: (key: string) => void, ended: AbortSignal): void {
  controls.set(session, new NativeModeControl(write, ended))
}

export function releaseAntigravityMode(session: PtySession): void {
  controls.delete(session)
}

export async function changeAntigravityMode(session: PtySession, mode: string, signal: AbortSignal): Promise<void> {
  const control = controls.get(session)
  if (!control) throw new Error('The native session has ended.')
  await control.change(mode, signal)
}

/** Every complete frame names the mode agy is in. */
export function observeAntigravityMode(chat: AntigravityChat, screen: TerminalInputScreen): void {
  observeFrames(screen, AGY_PROMPT_READY, antigravityModeFrame, (lines) => {
    const mode = antigravityPermissionMode(lines)
    const { session } = chat
    if (!session || !mode) return
    try {
      observeEngineMode(session, mode)
      controls.get(session)?.observe(mode)
    } catch (error) {
      warnLog('antigravity-mode', String(error))
    }
  })
}
