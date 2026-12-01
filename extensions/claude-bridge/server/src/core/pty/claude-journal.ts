// The Claude driver's continuation (conversation/continuation.ts): Claude Code
// has no import of another engine's history, so Bridge writes it into the
// CLI's own transcript — the JSONL file `--resume` reads — while no CLI
// process runs on it.
//
// Turns of the other engines become ordinary records of that file: user
// messages, assistant text, and gateway tool calls with their full results as
// `tool_use` / `tool_result` (every engine calls the same Bridge gateway; only
// the MCP prefix differs, engines.ts). What Claude cannot be given natively is
// left out of the file and stays in the unified log: the other engines'
// reasoning (Claude accepts only its own signed thinking) and their side
// chains. A call to a tool Claude does not have becomes assistant text; a call
// Claude itself made (its earlier, lost session) stays its own tool call.
//
// The records take the shape of the CLI's own lines (fixtures/claude-cli-lines.jsonl:
// the keys of real CLI records, the image block of a real tool result) and
// carry the envelope (version, cwd, git branch, entry point) of the session's
// last real record. Assistant records are finished Messages API turns (`msg_`
// id, a stop reason): the resume repair (jsonl-repair.ts) cuts a transcript
// after any assistant record that is not. Their usage is the honest size of
// the context at that record, by the estimate the CLI applies itself
// (claude-tokens.ts estimateTokens), so the CLI compacts on its own threshold.
//
// A write is idempotent: records already in the file (by uuid) are skipped,
// a torn last line is cut first, and the rest chain onto the file's last
// record — a write repeated after a crash adds nothing twice.

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { BRIDGE_MESSAGE_ID_PREFIX, lineEngine } from '../../shared/engine-accounting'
import { isTurnEntry, type ContinuationContext, type ConversationContinuation } from '../conversation/continuation'
import { CLAUDE_DELIVERY_BUDGET, estimateTokens } from './claude-tokens'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { cutTornTail, lastUuidIn, visitLinesBackwards, type LogItem } from '../conversation/unified-log'
import { gatewayToolFor } from '../engine/engines'
import { withoutContextBlocks } from '../engine/handoff'
import { DEFAULT_SESSION_MODEL } from '../config'
import { repairJsonlTail } from './jsonl-repair'

const ENGINE = 'claude' as const
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const digest = (text: string) => createHash('sha256').update(text).digest('hex')

/** The record's uuid: the log entry's own when it is one, else a stable one
 *  derived from it (a projected codex id such as `call_1:tool_use`). */
export function recordUuid(logUuid: string): string {
  if (UUID_RE.test(logUuid)) return logUuid
  const h = digest(`bridge-claude-record:${logUuid}`)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

/** A tool_use id the Messages API takes (`^[a-zA-Z0-9_-]+$`). */
export function toolUseId(id: string): string {
  return /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : `toolu_bridge_${digest(id).slice(0, 24)}`
}

/** The envelope of the session's records (the CLI's own fields). */
export interface JournalEnvelope {
  sessionId: string
  cwd: string
  /** CLI version, git branch and entry point of the session's last real
   *  record; omitted when it has none. */
  version?: string
  gitBranch?: string
  entrypoint?: string
  /** The Claude model this session continues on (the assistant records'). */
  model: string
}

export interface JournalContext extends JournalEnvelope {
  /** The record the first written one chains onto. */
  parent: string | null
  /** Tokens of the context the session holds before the first record. */
  context?: number
  /** Digest of the older part (ContinuationContext.earlier). */
  earlier?: string
}

/** One record to write: its uuid, role and content. */
interface Turn {
  uuid: string
  timestamp: string
  role: 'user' | 'assistant'
  content: string | ContentBlock[]
}

const DATA_URL = /^data:([\w+.-]+\/[\w+.-]+);base64,(.*)$/s

/** An image as the CLI writes it: a base64 source with its media type. A
 *  data URL (codex's form) becomes one; another URL is told as text. */
function claudeImage(block: ContentBlock): ContentBlock {
  const source = (block as { source?: { type?: string; url?: string } }).source
  if (source?.type !== 'url' || typeof source.url !== 'string') return block
  const m = DATA_URL.exec(source.url)
  if (!m) return { type: 'text', text: `[image: ${source.url}]` }
  return { type: 'image', source: { type: 'base64', media_type: m[1]!, data: m[2]! } } as unknown as ContentBlock
}

function claudeContent(blocks: readonly ContentBlock[]): ContentBlock[] {
  return blocks.map((b) => ((b.type as string) === 'image' ? claudeImage(b) : b))
}

function resultContent(content: string | ContentBlock[]): string | ContentBlock[] {
  return typeof content === 'string' ? content : claudeContent(content)
}

function text(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? text(b.content) : `[${b.type}]`))
    .join('\n')
}

/** The turns of the log items for Claude. A tool call whose result the items
 *  do not hold (a turn cut by the switch) is left out. Every record of one
 *  log entry gets its own uuid: the k-th one derived from `<uuid>#k`. */
function claudeTurns(items: readonly LogItem[], earlier: string | undefined): Turn[] {
  const answered = new Set<string>()
  const results = new Set<string>()
  for (const { entry } of items)
    if (isTurnEntry(entry) && Array.isArray(entry.message?.content))
      for (const b of entry.message.content) if (b.type === 'tool_result') results.add(b.tool_use_id)
  // Calls Claude has no tool for: their result is told as text, like the call.
  const asText = new Map<string, string>()
  const out: Turn[] = []
  if (earlier) {
    const first = items.find((i) => isTurnEntry(i.entry))?.entry
    out.push({
      uuid: recordUuid(`earlier:${first?.uuid ?? ''}`),
      timestamp: first?.timestamp ?? new Date().toISOString(),
      role: 'user',
      content: earlier,
    })
  }
  for (const { entry } of items) {
    if (!isTurnEntry(entry) || entry.isMeta) continue
    const content = entry.message?.content
    if (content === undefined) continue
    let k = 0
    const push = (role: 'user' | 'assistant', c: string | ContentBlock[]) => {
      out.push({
        uuid: recordUuid(k === 0 ? entry.uuid : `${entry.uuid}#${k}`),
        timestamp: entry.timestamp ?? new Date().toISOString(),
        role,
        content: c,
      })
      k++
    }
    if (typeof content === 'string') {
      const own = withoutContextBlocks(content).trim()
      if (own)
        push(entry.type as 'user' | 'assistant', entry.type === 'assistant' ? [{ type: 'text', text: own }] : own)
      continue
    }
    // Claude's own calls (an earlier session of it) keep their names.
    const ownEngine = lineEngine(entry) === ENGINE
    const blocks: ContentBlock[] = []
    for (const b of content) {
      if (b.type === 'text') {
        const own = withoutContextBlocks(b.text).trim()
        if (own) blocks.push({ type: 'text', text: own })
      } else if (b.type === 'tool_use' && b.id && results.has(b.id)) {
        const name = ownEngine ? b.name : gatewayToolFor(b.name, ENGINE)
        if (name) {
          answered.add(b.id)
          blocks.push({ type: 'tool_use', id: toolUseId(b.id), name, input: b.input ?? {} })
        } else {
          asText.set(b.id, b.name)
          blocks.push({ type: 'text', text: `[tool ${b.name}] ${JSON.stringify(b.input ?? {})}` })
        }
      } else if (b.type === 'tool_result') {
        if (answered.has(b.tool_use_id))
          blocks.push({ type: 'tool_result', tool_use_id: toolUseId(b.tool_use_id), content: resultContent(b.content) })
        else if (asText.has(b.tool_use_id))
          push('assistant', [{ type: 'text', text: `[${asText.get(b.tool_use_id)} result] ${text(b.content)}` }])
      } else if ((b.type as string) === 'image') {
        blocks.push(claudeImage(b))
      }
      // Thinking of another engine is not Claude's own signed reasoning.
    }
    if (blocks.length === 0) continue
    // A tool result is the user side of the API exchange; the rest keeps its role.
    const role = blocks.some((b) => b.type === 'tool_result') ? 'user' : (entry.type as 'user' | 'assistant')
    push(role, role === 'user' && blocks.every((b) => b.type === 'text') ? text(blocks) : blocks)
  }
  return out
}

/** Chain the turns into records of the session: each onto the one before,
 *  assistant records with the context size at them as their usage. */
function records(turns: readonly Turn[], ctx: JournalContext): JsonlEntry[] {
  const out: JsonlEntry[] = []
  let parent = ctx.parent
  let context = ctx.context ?? 0
  for (const turn of turns) {
    const own = estimateTokens(turn.content)
    out.push({
      parentUuid: parent,
      isSidechain: false,
      userType: 'external',
      ...(ctx.entrypoint ? { entrypoint: ctx.entrypoint } : {}),
      cwd: ctx.cwd,
      sessionId: ctx.sessionId,
      ...(ctx.version ? { version: ctx.version } : {}),
      ...(ctx.gitBranch !== undefined ? { gitBranch: ctx.gitBranch } : {}),
      type: turn.role,
      uuid: turn.uuid,
      timestamp: turn.timestamp,
      message:
        turn.role === 'user'
          ? { role: 'user', content: turn.content }
          : {
              id: `${BRIDGE_MESSAGE_ID_PREFIX}${digest(turn.uuid).slice(0, 24)}`,
              type: 'message',
              role: 'assistant',
              model: ctx.model,
              content: turn.content as ContentBlock[],
              // As the API ends a turn: on a tool call, `tool_use`.
              stop_reason:
                Array.isArray(turn.content) && turn.content.some((b) => b.type === 'tool_use')
                  ? 'tool_use'
                  : 'end_turn',
              stop_sequence: null,
              usage: {
                input_tokens: context,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 0,
                output_tokens: own,
              },
            },
    } as JsonlEntry)
    parent = turn.uuid
    context += own
  }
  return out
}

/** Claude transcript records for the log items (see the file's header). */
export function claudeRecords(items: readonly LogItem[], ctx: JournalContext): JsonlEntry[] {
  return records(claudeTurns(items, ctx.earlier), ctx)
}

type Facts = Partial<Pick<JournalEnvelope, 'version' | 'cwd' | 'gitBranch' | 'entrypoint'>>

function factsOf(e: JsonlEntry & { gitBranch?: unknown; entrypoint?: unknown }, out: Facts): void {
  if (out.version === undefined && typeof e.version === 'string') out.version = e.version
  if (out.cwd === undefined && typeof e.cwd === 'string') out.cwd = e.cwd
  if (out.gitBranch === undefined && typeof e.gitBranch === 'string') out.gitBranch = e.gitBranch
  if (out.entrypoint === undefined && typeof e.entrypoint === 'string') out.entrypoint = e.entrypoint
}

/** The session's state at the end of its transcript: the envelope of its last
 *  real records, and the tokens of its context — the usage of its last real
 *  answer plus the estimate of what follows it, as the CLI counts it. */
function transcriptState(file: string): { facts: Facts; context: number } {
  const facts: Facts = {}
  let after = 0
  let context: number | null = null
  let scanned = 0
  visitLinesBackwards(file, (line) => {
    scanned += line.length
    // Past the last answer, the envelope is looked for in a bounded tail only.
    if (context !== null && scanned > FACTS_SCAN_CHARS) return true
    let e: JsonlEntry & { gitBranch?: unknown; entrypoint?: unknown }
    try {
      e = JSON.parse(line)
    } catch {
      return false // torn line
    }
    factsOf(e, facts)
    if (isTurnEntry(e)) {
      const usage = e.message?.usage
      if (e.type === 'assistant' && usage && e.message?.model !== '<synthetic>') {
        context =
          after +
          usage.input_tokens +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          usage.output_tokens
      } else after += estimateTokens(e.message?.content)
    }
    // A session without any answer: its whole content is the estimate.
    return context !== null && facts.version !== undefined && facts.cwd !== undefined
  })
  return { facts, context: context ?? after }
}

/** Characters of a transcript's tail searched for its envelope. */
const FACTS_SCAN_CHARS = 4 * 1024 * 1024

/** The envelope of the conversation's Claude records, when any are in it. */
function factsIn(items: readonly LogItem[]): Facts {
  const facts: Facts = {}
  for (let i = items.length - 1; i >= 0; i--) {
    const e = items[i]!.entry
    if (isTurnEntry(e) && lineEngine(e) === ENGINE) factsOf(e, facts)
  }
  return facts
}

/** Which of `wanted` the file holds as record uuids, read in chunks with the
 *  event loop free between them (a transcript can be hundreds of MB). */
async function presentIn(file: string, wanted: ReadonlySet<string>): Promise<Set<string>> {
  const found = new Set<string>()
  if (wanted.size === 0) return found
  const fh = await fs.promises.open(file, 'r')
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024)
    let carry = ''
    for (let pos = 0; ;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      const nl = buf.lastIndexOf(10, bytesRead - 1)
      const chunk = carry + buf.toString('utf8', 0, nl === -1 ? 0 : nl + 1)
      carry = nl === -1 ? carry + buf.toString('utf8', 0, bytesRead) : buf.toString('utf8', nl + 1, bytesRead)
      for (const m of chunk.matchAll(/"uuid":"([^"]+)"/g)) if (wanted.has(m[1]!)) found.add(m[1]!)
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    for (const m of carry.matchAll(/"uuid":"([^"]+)"/g)) if (wanted.has(m[1]!)) found.add(m[1]!)
  } finally {
    await fh.close()
  }
  return found
}

function append(file: string, lines: readonly JsonlEntry[]): void {
  if (lines.length === 0) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  // A write cut by a crash leaves a line without its newline: never glue onto it.
  cutTornTail(file)
  fs.appendFileSync(file, lines.map((r) => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 })
}

export const claudeContinuation: ConversationContinuation = {
  budget: CLAUDE_DELIVERY_BUDGET,
  async sync(target, items, context: ContinuationContext) {
    const file = nativeTranscriptPath(target)!
    if (!fs.existsSync(file)) return { kind: 'fallback', reason: 'native_sync_failed', detail: 'transcript missing' }
    // The tail is made whole first, as for a resume: the records chain onto
    // the last real entry.
    await repairJsonlTail(file)
    cutTornTail(file)
    const turns = claudeTurns(items, context.earlier)
    const present = await presentIn(file, new Set(turns.map((t) => t.uuid)))
    const fresh = turns.filter((t) => !present.has(t.uuid))
    if (fresh.length === 0) return { kind: 'delivered' }
    const state = transcriptState(file)
    const seen = factsIn(items)
    append(
      file,
      records(fresh, {
        sessionId: target.nativeId,
        cwd: state.facts.cwd ?? target.settingsDir,
        version: state.facts.version ?? seen.version,
        gitBranch: state.facts.gitBranch ?? seen.gitBranch,
        entrypoint: state.facts.entrypoint ?? seen.entrypoint,
        model: target.model ?? DEFAULT_SESSION_MODEL,
        parent: lastUuidIn(file),
        context: state.context,
      }),
    )
    return { kind: 'delivered' }
  },
  async seed(target, items, context: ContinuationContext) {
    const nativeId = randomUUID()
    const seen = factsIn(items)
    const lines = claudeRecords(items, {
      sessionId: nativeId,
      cwd: target.settingsDir,
      version: seen.version,
      gitBranch: seen.gitBranch,
      entrypoint: seen.entrypoint,
      model: target.model ?? DEFAULT_SESSION_MODEL,
      parent: null,
      ...(context.earlier ? { earlier: context.earlier } : {}),
    })
    if (lines.length === 0) return { kind: 'fallback', reason: 'native_seed_failed', detail: 'no turns to write' }
    append(nativeTranscriptPath({ settingsDir: target.settingsDir, nativeId })!, lines)
    return { kind: 'seeded', nativeId }
  },
  async discard(target) {
    const file = nativeTranscriptPath(target)!
    fs.rmSync(file, { force: true })
    try {
      fs.rmdirSync(path.dirname(file)) // only when nothing else is in it
    } catch {
      /* not empty, or gone */
    }
  },
}
