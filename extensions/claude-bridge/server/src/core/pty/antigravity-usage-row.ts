// The status row under an Antigravity chat's input: the account's quota windows
// for the chat's model and agy's count of the context window.
import type { EngineContextFact } from '@kamin/bridge-contracts/engine-accounting'
import { engineContextUsage, type SessionUsageWindow } from '@kamin/bridge-contracts/session-usage'
import { observeNativeWindow } from '../engine/native-capacity'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { loadAntigravityModels, type AgyModel } from './antigravity-catalog'
import type { AntigravityChat } from './antigravity-chat'
import { agyContextReading } from './antigravity-context'
import { agyUsageWindows, lastAntigravityBuckets, loadAntigravityUsage } from './antigravity-usage'
import { sessionUsagePublisher } from './usage-publisher'

/** Each model's window as agy's status line reported it (context_window_size).
 *  That model compacts at the Claude threshold; an unseen model uses Bridge's window, as a Claude model whose
 *  window is unknown. */
const modelWindows = new Map<string, number>()
export const knownAgyWindow = (model: string | null | undefined): number | null =>
  (model && modelWindows.get(model)) || null

/** After a turn the quota is read again at most this often (each read starts
 *  agy's `/usage`, which runs no model turn); otherwise the 5-minute cache. */
const REFRESH_MS = 60_000
let lastReadAt = 0

type Owner = AntigravityChat['conversation']

export class AntigravityUsageRow {
  private readonly resets = new Map<string, string>()
  // Each part for the conversation it was read for.
  private quota: { owner: Owner; windows: SessionUsageWindow[]; at: string } | null = null
  private context: { owner: Owner; fact: EngineContextFact } | null = null

  constructor(private readonly chat: AntigravityChat) {}

  /** The quota windows of the shared account, as agy's own /usage reports them (antigravity-usage.ts). */
  publish(afterTurn = false): void {
    const { chat } = this
    const owner = chat.conversation
    const fresh = afterTurn && Date.now() - lastReadAt >= REFRESH_MS
    Promise.all([loadAntigravityUsage(fresh), loadAntigravityModels().catch(() => [] as AgyModel[])]).then(
      ([, models]) => {
        const read = lastAntigravityBuckets()
        // Only a read that happened counts toward the next fresh one.
        if (read) lastReadAt = Math.max(lastReadAt, Date.parse(read.at))
        const { session } = chat
        if (chat.exited || chat.conversation !== owner || !session || session.state !== 'running' || !read) return
        // agy's name of the chat's model family (`Gemini 4 Neon (High)` → `Gemini 4 Neon`).
        const name = models.find((m) => m.id === session.model)?.name.replace(/\s*\([^()]*\)\s*$/, '')
        this.quota = { owner, windows: agyUsageWindows(read.buckets, name, this.resets), at: read.at }
        this.send()
      },
      () => {},
    )
  }

  /** StatusLineData.quota uses /usage bucket ids and a relative countdown.
   *  Observe the deadline once per payload, never when the cached quota is read. */
  learnQuota(quota: unknown): void {
    if (!isRecord(quota)) return
    for (const [id, value] of Object.entries(quota).slice(0, 50)) {
      if (!isRecord(value)) continue
      const seconds = value.reset_in_seconds
      if (value.disabled === true) this.resets.delete(id)
      else if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 && seconds < 366 * 86400)
        this.resets.set(id, new Date(Date.now() + seconds * 1000).toISOString())
      else this.resets.delete(id)
    }
  }

  /** agy's own count of its context (antigravity-context.ts): agy compacts by
   *  it, so the chat's meter shows it, live and in the journal, including a
   *  zero; while agy has measured nothing the occupancy stays unknown. */
  learnContext(window: unknown): void {
    const { session, conversation, compactAt } = this.chat
    const reading = agyContextReading(window, compactAt)
    if (!reading) return
    if (session?.model) modelWindows.set(session.model, reading.window)
    if (session) observeNativeWindow('antigravity', session.model, reading.window)
    if (!reading.fact || !conversation) return
    conversation.transcript.context(reading.fact.tokens, reading.fact.window)
    const known = this.context?.owner === conversation ? this.context.fact : null
    if (known?.tokens === reading.fact.tokens && known.window === reading.fact.window) return
    this.context = { owner: conversation, fact: reading.fact }
    this.send()
  }

  private send(): void {
    const { session, conversation, compactAt } = this.chat
    if (!session || session.state !== 'running') return
    const windows = this.quota?.owner === conversation ? this.quota : null
    const counted = this.context && this.context.owner === conversation ? this.context.fact : null
    if (!windows?.windows.length && !counted) return
    sessionUsagePublisher(session).publish(
      {
        windows: windows?.windows ?? [],
        ...engineContextUsage(counted, knownAgyWindow(session.model)),
        // The meter's 100% is where this agy compacts, as in Claude chats.
        autoCompactAt: compactAt,
        model: session.model ?? null,
        effort: session.effort ?? null,
        observedAt: new Date().toISOString(),
        limitsObservedAt: windows?.at ?? null,
        engine: 'antigravity',
      },
      { deduplicate: false },
    )
  }
}
