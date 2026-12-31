// What agy's status line says about the chat besides its state: the model it
// runs, its cost and which of its fields Bridge has not seen yet.
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { cachedAntigravityModels, loadAntigravityModels } from './antigravity-catalog'
import type { AntigravityChat } from './antigravity-chat'
import { observeAntigravityDefaultModel, statusLineModel } from './antigravity-default-model'
import { agyEffortOf } from './antigravity-models'
import type { AntigravityUsageRow } from './antigravity-usage-row'
import { sendToClient } from './session-io'

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
/** An object as its first keys, each cut to 40 characters and described. */
const outline = (value: Record<string, unknown>, limit: number, describe: (v: unknown) => string) =>
  Object.entries(value)
    .slice(0, limit)
    .map(([key, v]) => `${key.slice(0, 40)}${describe(v)}`)

export class AntigravityStatusLine {
  private readonly shapes = { model: new Set<string>(), status: new Set<string>(), cost: new Set<string>() }
  private catalogAsked = false

  constructor(
    private readonly chat: AntigravityChat,
    private readonly usage: AntigravityUsageRow,
  ) {}

  read(status: Record<string, unknown>): void {
    this.usage.learnQuota(status.quota)
    this.usage.learnContext(status.context_window)
    this.learnShape(status)
    this.learnModel(status.model)
    this.learnCost(status.cost)
  }

  /** The model a chat started without --model runs: agy's default, from its
   *  /model command at launch or a status line naming it, whichever is first. */
  defaultModel(id: string, observed: boolean): void {
    const { session, exited } = this.chat
    if (exited || !session || session.model || session.state !== 'running') return
    session.model = id
    session.effort = agyEffortOf(id)?.level ?? null
    if (observed) observeAntigravityDefaultModel(id)
    sendToClient(session.ws, {
      type: 'session:model-changed',
      sessionId: session.id,
      model: session.model,
      effort: session.effort,
      inPlace: true,
    })
    this.usage.publish()
  }

  /** Each new shape is recorded once: names and types, never values. */
  private isNew(kind: keyof typeof this.shapes, shape: string, limit: number): boolean {
    const seen = this.shapes[kind]
    if (seen.has(shape) || seen.size >= limit) return false
    seen.add(shape)
    return true
  }

  // The model agy runs when Bridge named none (its default) may also come from
  // a status line that names it (StatusLineData.model {id, display_name, effort}).
  // Taken only when the id is one of `agy models`, so a later restart or a
  // wake can pass it as --model and an effort change checks its variants. The
  // id is recorded only then too.
  private learnModel(info: unknown): void {
    if (!this.chat.session) return
    const models = cachedAntigravityModels()
    // One read of the list per chat when nothing is cached (a failing
    // `agy models` must not start the CLI again on every status line).
    if (!models && !this.catalogAsked) {
      this.catalogAsked = true
      void loadAntigravityModels().catch(() => {})
    }
    const id = statusLineModel(info, models)
    const shape = isRecord(info) ? outline(info, 20, (v) => `:${typeOf(v)}`).join(',') : typeOf(info)
    if (this.isNew('model', shape, 8))
      this.chat.diagnostic('status line model', { model: shape, ...(id ? { catalogId: id } : {}) })
    if (id) this.defaultModel(id, true)
  }

  // The status line's fields, as key and value type (nested one level): which
  // of agy's own numbers Bridge could show.
  private learnShape(status: Record<string, unknown>): void {
    const shape = outline(status, 30, (v) =>
      isRecord(v) ? `{${outline(v, 12, () => '').join(',')}}` : `:${typeOf(v)}`,
    ).join(' ')
    if (this.isNew('status', shape, 4)) this.chat.diagnostic('status line shape', { shape })
  }

  // agy's own cost of the conversation (StatusLineData.cost {total_usd,
  // subagent_usd, estimated}): the chat's cost line prefers it to Bridge's
  // price table. Numbers are recorded as categories.
  private learnCost(cost: unknown): void {
    const kind = (v: unknown) => (typeof v === 'number' ? (v > 0 ? 'positive' : 'zero') : typeof v)
    const shape = isRecord(cost)
      ? outline(cost, 10, (v) => `:${kind(v)}`).join(',')
      : cost === undefined
        ? 'absent'
        : typeof cost
    if (this.isNew('cost', shape, 8)) this.chat.diagnostic('status line cost', { cost: shape })
    if (!isRecord(cost) || typeof cost.total_usd !== 'number') return
    this.chat.conversation?.transcript.cost(cost.total_usd, cost.estimated === true)
  }
}
