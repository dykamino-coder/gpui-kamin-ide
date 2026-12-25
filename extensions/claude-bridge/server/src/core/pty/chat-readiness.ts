// Whether a chat can take the next message, from what its CLI and its screen
// say, and a journal line whenever that or what holds the chat changes. A chat
// that stayed busy after its turn is explained by the line that opened the wait.
import { lifecycleLog } from '../logging/lifecycle'
import type { InputSurface } from './input-surface-owner'
import type { ProgramStatus } from './program-status'

export interface ReadinessFacts {
  /** The mod reported a turn that is not over. */
  turnOpen: boolean
  terminal: ProgramStatus | undefined
  screen: InputSurface['kind'] | undefined
  /** The mod answers: a question of the CLI is then no work of its turn. */
  hasMod: boolean
  startRefused: boolean
}

export class ChatReadiness {
  private last?: string
  private since = 0

  constructor(private readonly now: () => number = Date.now) {}

  read(sessionId: string, { turnOpen, terminal, screen, hasMod, startRefused }: ReadinessFacts) {
    const waiting = !startRefused && terminal === 'blocked'
    const isWorking = turnOpen || terminal === 'working' || (!hasMod && waiting)
    const covered = screen === 'panel' || screen === 'busy'
    const promptReady = !startRefused && !isWorking && !waiting && !covered
    const holds = {
      turnOpen,
      ...(terminal === 'working' || terminal === 'blocked' ? { terminal } : {}),
      ...(covered ? { screen } : {}),
      ...(startRefused ? { startRefused } : {}),
    }
    const state = JSON.stringify(holds)
    if (state !== this.last) {
      const now = this.now()
      const lasted = this.last === undefined ? undefined : now - this.since
      lifecycleLog('chat_readiness', { sessionId, ready: promptReady, ...holds, lastedMs: lasted })
      this.last = state
      this.since = now
    }
    return { waiting, isWorking, promptReady }
  }
}
