// What the lines of one transcript become in the statistics: rows of
// `jsonl_events`, an engine's usage and cost, and the figures of the session
// list. Lines are taken in the order of the file and handed out in batches.
import type { DuckDBValue } from '@duckdb/node-api'
import type { UsageBlock } from '@kamin/bridge-contracts/anthropic-pricing'
import {
  engineContextOf,
  isBridgeRecord,
  isEngineUsageLine,
  isServiceUsage,
  isUsagelessItemLine,
  lineEngine,
} from '@kamin/bridge-contracts/engine-accounting'
import type { CostLine, EngineCostProjection } from '@kamin/bridge-contracts/engine-cost-projection'
import { legacyServiceUsage } from '@kamin/bridge-contracts/legacy-usage'
import type { SessionMeta } from './sweep-session-meta'

interface ContentBlock {
  type?: string
  text?: string
  name?: string
  tool_use_id?: string
}

/** A line of a transcript, as far as the statistics read it. */
export interface TranscriptRecord extends CostLine {
  parentUuid?: string | null
  isMeta?: boolean
  model?: string
  usage?: UsageBlock
  message?: { id?: string; model?: string; content?: string | ContentBlock[]; usage?: UsageBlock }
}

/** What is stored together. Each row starts with its uuid. */
export interface TranscriptBatch {
  events: DuckDBValue[][]
  costs: DuckDBValue[][]
  usageGroups: DuckDBValue[][]
  costGroups: DuckDBValue[][]
  /** Answers found to be the engine's own work, not the chat's. */
  services: string[]
  /** Rows an older sweep made of codex lines that are no answers. */
  phantoms: string[]
}

const emptyBatch = (): TranscriptBatch => ({
  events: [],
  costs: [],
  usageGroups: [],
  costGroups: [],
  services: [],
  phantoms: [],
})

interface TranscriptRowsOptions {
  sessionId: string
  projection: EngineCostProjection
  meta: SessionMeta
  /** The transcript is read from its start: rows of an older sweep may be there. */
  fromStart: boolean
  /** Whether the database has this usage or cost line already. */
  isStored(table: 'engine_usage_groups' | 'engine_costs', uuid: string): Promise<boolean>
}

/** What a row says besides the session, the time and the engine. */
interface Event {
  uuid: string
  type: string
  model?: string
  input?: number
  output?: number
  cacheRead?: number
  cacheWrite?: number
  cacheWrite1h?: number
  /** A fast-mode answer, which costs more. */
  fast?: boolean
  tool?: string
  messageId?: string
}

/** Text the CLI writes into a chat in the person's place. */
const INTERRUPTIONS: ReadonlySet<string> = new Set([
  '[Request interrupted by user]',
  '[Request interrupted by user for tool use]',
  '[Skipped by user]',
])

const validTime = (value: unknown): value is string => typeof value === 'string' && !!Date.parse(value)

const blocksOf = ({ message }: TranscriptRecord): ContentBlock[] =>
  Array.isArray(message?.content) ? message.content : []

const toolResultOf = (record: TranscriptRecord): ContentBlock | undefined =>
  blocksOf(record).find((block) => block?.type === 'tool_result')

function promptOf(record: TranscriptRecord): string {
  const content = record.message?.content
  if (typeof content === 'string') return content.trim()
  return blocksOf(record)
    .filter((block) => block?.type === 'text')
    .map((block) => block.text || '')
    .join('\n')
    .trim()
}

export class TranscriptRows {
  private batch = emptyBatch()
  /** Records Bridge wrote into this Claude transcript. */
  private readonly bridgeRecords = new Set<string>()

  constructor(private readonly options: TranscriptRowsOptions) {}

  /** Rows waiting to be stored. */
  get size(): number {
    return Object.values(this.batch).reduce((sum, rows) => sum + rows.length, 0)
  }

  take(): TranscriptBatch {
    const batch = this.batch
    this.batch = emptyBatch()
    return batch
  }

  async add(record: TranscriptRecord): Promise<void> {
    const { meta } = this.options
    this.settleLegacyUsage(record)
    if (meta.takeTitle(record)) return
    if (record.type === 'system' && record.subtype === 'compact_boundary') return meta.compacted()
    const isUsage = isEngineUsageLine(record)
    if (isUsage || record.subtype === 'engine_cost') await this.addCost(record, isUsage)
    if (record.subtype === 'engine_cost') return
    const context = engineContextOf(record)
    if (context !== null) {
      meta.context = context
      return
    }
    if (typeof record.uuid !== 'string') return
    // The tokens of a codex answer come on a line of their own: the one row that bills it.
    if (isUsage) this.addAnswer(record, record.uuid, isServiceUsage(record) ? 'service' : 'assistant', record.uuid)
    else if ((record.type !== 'user' && record.type !== 'assistant') || this.isImported(record, record.uuid)) return
    else if (record.type === 'user') this.addPrompt(record, record.uuid)
    else this.addAnswer(record, record.uuid, 'assistant', record.message?.id)
  }

  /** An old transcript shows only at the compaction that the usage before it
   *  was the compaction's own (legacy-usage.ts). */
  private settleLegacyUsage(record: TranscriptRecord): void {
    const { meta, projection } = this.options
    const legacy = (projection.state.legacyUsage ??= {})
    const service = legacyServiceUsage(legacy, record)
    if (service) {
      this.batch.services.push(service)
      meta.context = legacy.contextBefore ?? 0
    }
    if (isEngineUsageLine(record)) legacy.contextBefore = meta.context
  }

  /** An engine's usage or its own price. A line stored before is not counted
   *  again when reading resumes in front of it. */
  private async addCost(record: TranscriptRecord, isUsage: boolean): Promise<void> {
    const { sessionId, projection, isStored } = this.options
    if (await isStored(isUsage ? 'engine_usage_groups' : 'engine_costs', record.uuid ?? '')) return
    const engine = lineEngine(record)
    const cost = projection.accept(record)
    const { usage } = projection
    if (usage && validTime(record.timestamp))
      this.batch.usageGroups.push([usage.uuid, sessionId, usage.group, record.timestamp, engine, usage.tokens])
    if (cost && validTime(cost.timestamp)) {
      this.batch.costs.push([cost.uuid, sessionId, cost.timestamp, engine, cost.usd, cost.estimated])
      this.batch.costGroups.push([cost.uuid, sessionId, cost.group, cost.tokens, cost.count])
    }
  }

  /** Another engine's turn that Bridge gave a Claude session: counted where it
   *  happened. Its tool results follow it in the file. */
  private isImported(record: TranscriptRecord, uuid: string): boolean {
    const imported =
      isBridgeRecord(record) ||
      (record.type === 'user' &&
        typeof record.parentUuid === 'string' &&
        this.bridgeRecords.has(record.parentUuid) &&
        !!toolResultOf(record))
    if (imported) this.bridgeRecords.add(uuid)
    return imported
  }

  private addPrompt(record: TranscriptRecord, uuid: string): void {
    if (!validTime(record.timestamp) || record.isMeta) return
    const result = toolResultOf(record)
    if (result) return this.addEvent(record, { uuid, type: 'tool_result', messageId: result.tool_use_id })
    const text = promptOf(record)
    if (!text || text.startsWith('[Caveat:') || INTERRUPTIONS.has(text)) return
    this.options.meta.nameByMessage(text)
    // Its model is that of the next answer (model-estimates.ts).
    this.addEvent(record, { uuid, type: 'user' })
  }

  /** Token kinds stay apart, so a sum of them counts nothing twice. */
  private addAnswer(record: TranscriptRecord, uuid: string, type: string, messageId: string | undefined): void {
    if (!validTime(record.timestamp)) return
    const { meta, fromStart } = this.options
    const model = record.model ?? record.message?.model
    blocksOf(record)
      .filter((block) => block?.type === 'tool_use' && block.name)
      .forEach(({ name }, index) =>
        this.addEvent(record, { uuid: `${uuid}#tool${index}`, type: 'tool_use', model, tool: name, messageId }),
      )
    // A codex item is content only: its answer is billed by a usage line.
    if (isUsagelessItemLine(record)) {
      if (fromStart) this.batch.phantoms.push(uuid)
      return
    }
    const usage = record.usage ?? record.message?.usage
    const input = usage?.input_tokens ?? 0
    const cacheRead = usage?.cache_read_input_tokens ?? 0
    const cacheWrite = usage?.cache_creation_input_tokens ?? 0
    // A `<synthetic>` answer has no tokens and says nothing about the context.
    if (model !== '<synthetic>' && type !== 'service')
      meta.context = Math.max(meta.context, input + cacheRead + cacheWrite)
    const cacheWrite1h = Math.max(0, Math.min(cacheWrite, usage?.cache_creation?.ephemeral_1h_input_tokens ?? 0))
    const output = usage?.output_tokens
    const fast = usage?.speed === 'fast'
    this.addEvent(record, { uuid, type, model, input, output, cacheRead, cacheWrite, cacheWrite1h, fast, messageId })
  }

  private addEvent(record: TranscriptRecord, event: Event): void {
    const { uuid, type, input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cacheWrite1h = 0 } = event
    this.batch.events.push([
      uuid,
      this.options.sessionId,
      record.timestamp!,
      type,
      event.model || null,
      input,
      output,
      cacheRead,
      cacheWrite,
      event.tool ?? null,
      event.messageId ?? null,
      cacheWrite1h,
      lineEngine(record),
      event.fast || null,
    ])
  }
}
