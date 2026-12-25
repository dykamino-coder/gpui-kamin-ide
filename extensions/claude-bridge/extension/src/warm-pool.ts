// After a cold start the other open sessions get their tabs in the background,
// with the transcript already painted from the local disk mirror, so that the
// first switch to one shows it at once. No server is involved: a warm tab
// connects when it is selected. (A replay of every chat at start used to stall
// the extension host.)
import * as kaminide from 'kaminide'
import { openSessionRecord } from '@kamin/bridge-client/host'
import { readBridgeMeta } from './agent-session'
import type { BridgeHost } from './bridge-host'
import { nativeSessionRecord } from './native-session-record'
import type { SessionPairs } from './session-pairs'

/** Leaves the start to the session the user is looking at: its connect, its
 *  MCP discovery and its first replay. */
const RESTORE_DELAY_MS = 4000
const POOL_MAX = 4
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

  schedule(): void {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        this.restore()
      } catch (error) {
        // An optimisation: the sessions open without it, only later.
        console.warn('[sessions] Could not prepare the recent chats', error)
      }
    }, RESTORE_DELAY_MS)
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
      if (!connection) return
      void connection.replayFromMirror().then(
        (painted) => connection.replayJsonlToRenderer({ mirrorPainted: painted > 0 }),
        () => connection.replayJsonlToRenderer(),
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
