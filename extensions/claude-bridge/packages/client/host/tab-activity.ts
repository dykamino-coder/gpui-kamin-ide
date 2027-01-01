// A tab's activity for its page: the session's own plus whether the Claude CLI
// answers Bridge. Only a page shows that, so the public session carries none.
import { SessionActivity, type SessionActivityUpdate, type TurnStopState } from '../session/session-activity.js'
import type { SessionActivityFrame } from '../session/session-activity-frame.js'
import { TurnStop } from './turn-stop.js'

/** Every update repeats the state: a reloaded page gets only the last one. */
export class TabActivity extends SessionActivity {
  private pluginsPending?: boolean
  private process?: string
  private link?: SessionActivityUpdate['cliLink']
  private unconfirmed = false
  private works = false
  readonly stop: TurnStop

  constructor(stopped: (stop: TurnStopState | null) => void = () => {}) {
    super()
    this.stop = new TurnStop(stopped, () => this.works)
  }

  /** A replacement owns no turn from the lost process. A live attachment
   *  replays its own activity, and a transcript can replay old interruptions. */
  replace(sessionId: string): SessionActivityUpdate | undefined {
    if (!this.process || this.process === sessionId) return
    return this.read({
      type: 'session:activity', sessionId, hookDriven: true, rawTitle: '',
      isWorking: false, promptReady: true, waiting: false,
    })
  }

  /** The chat is back with its session. A turn that ran before may have ended
   *  meanwhile; the server says so right behind, and until then nobody knows. */
  returned(sessionId: string): SessionActivityUpdate | undefined {
    if (this.process !== sessionId) return
    const last = this.same(sessionId)
    if (!last.isWorking && last.promptReady !== false) return
    this.unconfirmed = true
    return { ...last, unconfirmed: true }
  }

  /** The server has sent all it holds: what it did not speak of is as it was. Or
   *  `silent`: it is older, and says nothing at the end. Then too, unless the
   *  person stopped the turn: silence does not say that it runs on. */
  settled(silent = false): SessionActivityUpdate | undefined {
    if (!this.unconfirmed || !this.process || (silent && this.stop.open)) return
    this.unconfirmed = false
    this.stop.answered(this.works)
    return this.same(this.process)
  }

  private same(sessionId: string): SessionActivityUpdate {
    return this.read({ type: 'session:activity', sessionId, hookDriven: true })
  }

  override read(frame: SessionActivityFrame): SessionActivityUpdate {
    // Another process has its own connection.
    if (this.link && this.process !== frame.sessionId) this.link = null
    if (this.pluginsPending && (this.process !== frame.sessionId || frame.hibernation)) this.pluginsPending = false
    if (typeof frame.pluginsPending === 'boolean') this.pluginsPending = frame.pluginsPending
    if (this.process !== frame.sessionId || frame.hibernation || typeof frame.isWorking === 'boolean') this.unconfirmed = false
    if (this.process !== frame.sessionId || frame.hibernation) {
      this.works = false
      this.stop.forget()
    }
    this.process = frame.sessionId
    if (typeof frame.isWorking === 'boolean') {
      this.works = frame.isWorking
      this.stop.answered(frame.isWorking)
    }
    if (frame.cliLink === null) this.link = null
    else if (frame.cliLink) this.link = { state: frame.cliLink.state, since: Date.now() - frame.cliLink.silentMs }
    const update = super.read(frame)
    if (this.pluginsPending !== undefined) update.pluginsPending = this.pluginsPending
    if (this.unconfirmed) update.unconfirmed = true
    return this.link === undefined ? update : { ...update, cliLink: this.link }
  }
}
