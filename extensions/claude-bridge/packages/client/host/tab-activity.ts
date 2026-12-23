// A tab's activity for its page: the session's own plus whether the Claude CLI
// answers Bridge. Only a page shows that, so the public session carries none.
import { SessionActivity, type SessionActivityUpdate } from '../session/session-activity.js'
import type { SessionActivityFrame } from '../session/session-activity-frame.js'

/** Every update repeats the state: a reloaded page gets only the last one. */
export class TabActivity extends SessionActivity {
  private process?: string
  private link?: SessionActivityUpdate['cliLink']

  override read(frame: SessionActivityFrame): SessionActivityUpdate {
    // Another process has its own connection.
    if (this.link && this.process !== frame.sessionId) this.link = null
    this.process = frame.sessionId
    if (frame.cliLink === null) this.link = null
    else if (frame.cliLink) this.link = { state: frame.cliLink.state, since: Date.now() - frame.cliLink.silentMs }
    const update = super.read(frame)
    return this.link === undefined ? update : { ...update, cliLink: this.link }
  }
}
