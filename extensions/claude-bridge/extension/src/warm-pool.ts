// After a cold start the other open sessions get their tabs in the background,
// with the transcript already painted from the local disk mirror, so that the
// first switch to one shows it at once. No server is involved: a warm tab
// connects when it is selected. Replaying every chat at start would stall the
// extension host.
import * as kaminide from 'kaminide'
import { openSessionRecord } from '@kamin/bridge-client/host'
import { isAgentEngine } from '@kamin/bridge-host/shared/types'
import { readBridgeMeta } from './agent-session'
import type { BridgeHost } from './bridge-host'
import { nativeSessionRecord } from './native-session-record'
import type { SessionPairs } from './session-pairs'

/** Leaves the start to the session the user is looking at: its connect, its
 *  MCP discovery and its first replay. */
const RESTORE_DELAY_MS = 4000
const POOL_MAX = 4
/** The message journal is held by another program: it is read again. */
const JOURNAL_RETRY_MS = 2000
/** Painting goes one session at a time, spaced out. */
const PREFILL_START_MS = 8000
const PREFILL_STAGGER_MS = 3000

export class WarmPool {
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly prefills = new Set<ReturnType<typeof setTimeout>>()

  constructor(
    private readonly host: BridgeHost,
    private readonly pairs: SessionPairs,
    /** Sessions whose chat the user closed: only the user opens them again. */
    private readonly closed: ReadonlySet<string>,
    private readonly bind: (sessionId: string, tabId: string) => void,
  ) {}

  /** `waitingOnly`: a replaced host has its tabs back, only messages may be without one. */
  schedule(waitingOnly = false, delay = RESTORE_DELAY_MS): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        if (!this.openWaiting()) this.schedule(true, JOURNAL_RETRY_MS)
        if (!waitingOnly) this.restore()
      } catch (error) {
        // An optimisation: the sessions open without it, only later.
        console.warn('[sessions] Could not prepare the recent chats', error)
      }
    }, delay)
  }

  /** A chat with a message that has no outcome is open after every start, whatever the
   *  pool holds: a queued one goes out when the server answers, any other shows its card.
   *  False: the journal could not be read. */
  private openWaiting(): boolean {
    const { serverUrl, token } = this.host.getConfigStore().get()
    if (!token) return true
    const waiting = this.host.waitingChats()
    const tm = this.host.getTabManager()
    const asleep = { background: true, dormant: true }
    for (const { chatKey, conversation, engine, model, effort, cwd, queued, closed } of waiting ?? []) {
      const owner = kaminide.sessions.all.find((s) => s.metadata?.bridgeChatKey === chatKey ||
        (conversation && readBridgeMeta(s.metadata)?.conversationId === conversation))
      if (owner) {
        const current = this.pairs.tabs.get(owner.id)
        if (!queued || !owner.open || this.closed.has(owner.id) || (current && tm.getTab(current))) continue
        const tabId = openSessionRecord(tm, { serverUrl, token }, nativeSessionRecord(owner), asleep)
        if (!this.pairs.sessions.has(tabId)) this.bind(owner.id, tabId)
      } else if (!conversation && !closed) {
        // Its session was not written in time. The new tab gets one (ChatAdoption).
        openSessionRecord(tm, { serverUrl, token }, {
          cwd, chatKey, ...(isAgentEngine(engine) ? { engine, model, ...(effort ? { effort } : {}) } : {}),
        }, asleep)
      }
    }
    return waiting !== undefined
  }

  restore(): void {
    const cfg = this.host.getConfigStore().get()
    if (!cfg.token) return
    const tm = this.host.getTabManager()
    const activeId = kaminide.sessions.active?.id
    const candidates = kaminide.sessions.all
      .filter((s) => s.open && s.id !== activeId && !this.closed.has(s.id))
      .sort((a, b) => b.lastOpened - a.lastOpened)
    const seen = new Set<string>()
    let warmed = 0
    for (const s of candidates) {
      const id = readBridgeMeta(s.metadata)?.conversationId
      if (!id || seen.has(id)) continue
      seen.add(id)
      const current = this.pairs.tabs.get(s.id)
      if (current && tm.getTab(current)) continue
      const tabId = openSessionRecord(tm, { serverUrl: cfg.serverUrl, token: cfg.token }, nativeSessionRecord(s), {
        background: true,
        dormant: true,
      })
      // An alias of a live tab costs neither a slot nor a replay timer.
      if (!tabId || this.pairs.sessions.has(tabId)) continue
      this.bind(s.id, tabId)
      this.prefill(s.id, tabId, PREFILL_START_MS + warmed * PREFILL_STAGGER_MS)
      if (++warmed === POOL_MAX) break
    }
  }

  private prefill(sessionId: string, tabId: string, delay: number): void {
    const timer = setTimeout(() => {
      this.prefills.delete(timer)
      if (this.pairs.tabs.get(sessionId) !== tabId) return
      const connection = this.host.getTabManager().getConnection(tabId)
      // A first reveal (including a Zen pane) already requested its own
      // replay. A late broadcast would also invalidate other views.
      if (!connection || connection.wasShown) return
      this.host.getDrafts()?.ahead(tabId)
      void connection.replayFromMirror().then(
        (painted) => { if (!connection.wasShown) connection.replayJsonlToRenderer({ mirrorPainted: painted > 0 }) },
        () => { if (!connection.wasShown) connection.replayJsonlToRenderer() },
      )
    }, delay)
    this.prefills.add(timer)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    for (const timer of this.prefills) clearTimeout(timer)
    this.prefills.clear()
  }
}
