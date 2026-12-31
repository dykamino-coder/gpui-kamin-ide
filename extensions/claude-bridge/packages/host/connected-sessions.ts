import type { SubmissionJournal } from './submission-journal.js'

/** The session each tab is connected to, for messages that left for another one.
 *
 *  Servers before 6.3.289 list what they accepted only to a session that goes on. In any other
 *  session nobody is left to ask, and a message must not wait for an answer (INC-2026-0382). */
export class ConnectedSessions extends Map<string, string> {
  /** `silent`: the new session has listed nothing, and messages of the former one are in doubt. */
  constructor(private readonly journal: SubmissionJournal, private readonly inDoubt: ReadonlyMap<string, ReadonlySet<string>>,
    private readonly listed: ReadonlyMap<string, unknown>, private readonly silent: (tab: string, session: string) => void) { super() }

  /** True: the connection of this tab is gone. */
  lost(channel: string, tab: string, state: { status?: string; sessionId?: string } | undefined): boolean {
    if (channel !== 'connection-state-changed') return false
    if (['disconnected', 'connecting', 'error'].includes(state?.status ?? '')) return true
    if (state?.sessionId && this.get(tab) !== state.sessionId) this.entered(tab, state.sessionId)
    return false
  }

  private entered(tab: string, session: string): void {
    this.set(tab, session)
    const left = this.journal.submissions.of(tab).some(({ id, delivery }) =>
      this.inDoubt.get(tab)?.has(id) && delivery?.attempt?.session !== session)
    // The list comes right behind the session, on the same connection.
    if (left) setTimeout(() => {
      if (this.get(tab) === session && !this.listed.has(tab)) this.silent(tab, session)
    }, 1000).unref()
  }
}