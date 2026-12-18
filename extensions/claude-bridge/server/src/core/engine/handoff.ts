// ============================================================================
// The conversation so far, as text for an engine that joins it.
//
// A conversation can move between engines inside one chat (conversation/
// manifest.ts). A segment that starts a new native session gets the whole
// conversation as a hidden block in its first user turn — not in its system
// prompt: the session context stays exactly what a fresh chat gets (the
// provider's prompt cache stays valid), and no command-line argument carries
// the history (Linux caps one argument at 128 KiB, MAX_ARG_STRLEN). The block
// is built from Bridge's normalized transcript: user and assistant messages in
// full, tool calls and results cut like the Bridge Console shows them,
// thinking and sub-agent side chains left out.
//
// No model is called: the switch must not wait for one (owner, 2026-11-12).
// A conversation over the budget keeps its newest turns verbatim and lists
// the user's earlier requests; a rolling summary replaces that list in a
// follow-up change.
// ============================================================================

import { restoreHistoryMessage } from '../pty/message-file'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHmac, randomBytes } from 'node:crypto'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import {
  formatSwitchCompact,
  formatSwitchNotice,
  isSwitchEntry,
  resolveAssistantAuthor,
  updateTrackedAgent,
  type AgentIdentity,
  type SwitchMarkerEntry,
} from '../conversation/switch-record'
import { engineDescriptor, engineDisplayName } from './engines'

/** Tool input/result previews, as long as the Bridge Console shows them. */
export const HANDOFF_TOOL_PREVIEW_CHARS = 400
/** History budget in UTF-8 bytes (~12-20k tokens; Cyrillic or CJK text takes
 *  2-3 bytes a character, so a character budget would not bound the size). */
export const HANDOFF_BUDGET_BYTES = 64_000
/** Share of an over-budget history kept for the newest turns, verbatim. */
const RECENT_SHARE = 0.8

export interface HandoffTurn {
  role: 'user' | 'assistant' | 'system'
  text: string
  /** Authoring engine/model for assistant turns (e.g. "Claude (claude-opus-4-6)"). */
  author?: string
}

/** Hidden context Bridge adds to a user turn. The chat does not show it, and
 *  later handoffs leave it out (it repeats what the log already holds). */
export const CONTEXT_TAG = 'bridge-context'

// Native transcripts preserve text but have no Bridge metadata channel. A
// persistent local signature distinguishes our appended context from literal
// user markup, including after a server restart.
function signingKey(create: boolean): Buffer | null {
  const file = path.join(os.homedir(), '.kamin-bridge', 'context-signing-key')
  try {
    return fs.readFileSync(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (!create) return null
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  try {
    fs.writeFileSync(file, randomBytes(32), { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  return fs.readFileSync(file)
}

/** Only authenticated, length-delimited context added by Bridge is hidden. */
export function withoutContextBlocks(text: string): string {
  const marker = /(^|\n\n)<!-- bridge-context hmac=([a-f0-9]{64}) length=(\d+) -->\n/g
  if (!text.includes('<!-- bridge-context hmac=')) return text
  const key = signingKey(false)
  if (!key) return text
  let match: RegExpExecArray | null
  while ((match = marker.exec(text))) {
    const length = Number(match[3])
    if (!Number.isSafeInteger(length)) continue
    const start = match.index + match[0].length
    const block = text.slice(start, start + length)
    if (block.length !== length || createHmac('sha256', key).update(block).digest('hex') !== match[2]) continue
    // A leading block is separated from the user's text by a blank line.
    const end = match[1] === '' && text.startsWith('\n\n', start + length) ? start + length + 2 : start + length
    text = text.slice(0, match.index) + text.slice(end)
    marker.lastIndex = match.index
  }
  return text
}

function contextMarker(block: string): string {
  const signature = createHmac('sha256', signingKey(true)!).update(block).digest('hex')
  return `<!-- bridge-context hmac=${signature} length=${block.length} -->\n${block}`
}

/** A user message with Bridge's hidden context after it. */
export function withContextBlock(text: string, block: string): string {
  return `${text}\n\n${contextMarker(block)}`
}

/** A user message with Bridge's hidden context before it: the message must not
 *  open with what it starts with (a typed `/command` the engine's CLI would
 *  take as its own command), while the chat still shows only the user's text. */
export function withLeadingContextBlock(text: string, block: string): string {
  return `${contextMarker(block)}\n\n${text}`
}

export interface LegacyContextReceipt {
  engine: AgentEngineId
  nativeId: string
  uuid: string
  bytes: number
  sha256: string
}

export interface HandoffSource {
  messageFileRoots?: readonly string[]
  /** Proven unsigned service inserts from pre-signature Bridge versions. */
  legacyContexts?: readonly LegacyContextReceipt[]
  conversationId: string
  /** Engine of the segment the conversation comes from. */
  engine: AgentEngineId
  model: string | null
  /** Every engine that took part so far. */
  engines?: AgentEngineId[]
  /** The engine that joins: the note names the tools as it calls them. */
  target: AgentEngineId
  /** The joining engine continues its own native session, which holds the
   *  conversation up to where it left: the block is what happened since. */
  delta?: boolean
  /** The block is not sent with a user turn: it stands in the native session
   *  for the older part of what is written into it natively after it. */
  earlier?: boolean
  /** Current switch record to append at the end of the handoff when not yet committed. */
  switchMarker?: SwitchMarkerEntry
}

export interface Handoff {
  /** Hidden block for the joining engine's first user turn. */
  text: string
  turns: number
  /** Older turns were reduced to the list of the user's requests. */
  shortened: boolean
}

function flat(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f\x9b]/g, '').trim()
}

function preview(text: string, limit = HANDOFF_TOOL_PREVIEW_CHARS): string {
  const t = flat(text).replace(/\s+/g, ' ')
  return t.length > limit ? `${t.slice(0, limit)}… (${t.length} chars)` : t
}

function resultText(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? resultText(b.content) : `[${b.type}]`))
    .join('\n')
}

type TurnPiece = { role: HandoffTurn['role']; text: string; author?: string }

/** The turn pieces one transcript entry contributes, in order. Side chains
 *  (sub-agents), CLI meta lines, thinking and Bridge's own hidden context
 *  blocks are left out; switch markers become system turns; assistant turns
 *  carry authoring engine/model; tool calls and results are previews. */
function entryPieces(e: JsonlEntry, toolNames: Map<string, string>, tracked: AgentIdentity | null): TurnPiece[] {
  if (isSwitchEntry(e)) {
    return [{ role: 'system', text: formatSwitchNotice(e, tracked) }]
  }
  if (e.isSidechain || e.isMeta || (e.type !== 'user' && e.type !== 'assistant')) return []
  const content = e.message?.content
  if (content === undefined) return []
  // An answer can repeat its prompt with the hidden block: never carry it on.
  const own = (text: string) => flat(withoutContextBlocks(text))
  const author = e.type === 'assistant' ? resolveAssistantAuthor(e, tracked).label : undefined
  if (typeof content === 'string') return [{ role: e.type, text: own(content), ...(author ? { author } : {}) }]
  const out: TurnPiece[] = []
  for (const block of content) {
    if (block.type === 'text') out.push({ role: e.type, text: own(block.text), ...(author ? { author } : {}) })
    else if (block.type === 'tool_use') {
      if (block.id) toolNames.set(block.id, block.name)
      const toolAuthor = author ?? resolveAssistantAuthor(e, tracked).label
      out.push({
        role: 'assistant',
        text: `[tool ${block.name}] ${preview(JSON.stringify(block.input ?? {}))}`,
        author: toolAuthor,
      })
    } else if (block.type === 'tool_result') {
      const name = toolNames.get(block.tool_use_id) ?? 'tool'
      const toolAuthor = author ?? resolveAssistantAuthor(e, tracked).label
      out.push({
        role: 'assistant',
        text: `[${name} result] ${preview(resultText(block.content))}`,
        author: toolAuthor,
      })
    }
  }
  return out
}

/** User/assistant/switch turns of a Bridge transcript, tool calls with short results.
 *  Consecutive pieces of one role (and same author for assistant) form one turn. */
export function transcriptTurns(entries: readonly JsonlEntry[]): HandoffTurn[] {
  const turns: HandoffTurn[] = []
  const toolNames = new Map<string, string>()
  let tracked: AgentIdentity | null = null
  for (const e of entries) {
    for (const piece of entryPieces(e, toolNames, tracked)) {
      const t = piece.text.trim()
      if (!t) continue
      const last = turns[turns.length - 1]
      if (last && piece.role !== 'system' && last.role === piece.role && last.author === piece.author) {
        last.text += `\n${t}`
      } else {
        turns.push({ role: piece.role, text: t, ...(piece.author ? { author: piece.author } : {}) })
      }
    }
    tracked = updateTrackedAgent(tracked, e)
  }
  return turns
}

const bytes = (text: string) => Buffer.byteLength(text, 'utf8')

/** The last `limit` bytes of `text`, cut on a character boundary. */
function tailBytes(text: string, limit: number): string {
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= limit) return text
  let start = buf.length - limit
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) start++
  return buf.subarray(start).toString('utf8')
}

const label = (role: HandoffTurn['role'], author?: string) =>
  role === 'user' ? 'User' : role === 'system' ? '' : author ? `Assistant [${author}]` : 'Assistant'

function renderTurn(t: HandoffTurn): string {
  const prefix = label(t.role, t.author)
  return prefix ? `${prefix}: ${t.text}` : t.text
}

function renderTurns(turns: readonly HandoffTurn[]): string {
  return turns.map(renderTurn).join('\n\n')
}

/** Rendered size of one turn plus its separator, as the budget counts it. */
const turnBytes = (t: HandoffTurn) => bytes(renderTurn(t)) + 2

/** Whole-block budget in bytes (frame, history and note). */
function blockBudget(options: { budgetBytes?: number }): number {
  return options.budgetBytes ?? HANDOFF_BUDGET_BYTES
}

/** The chat-reading tools the note points at (project-sessions/tools.ts). */
export const HISTORY_TOOLS = [
  'project_session_search',
  'project_session_read',
  'project_session_outline',
  'project_session_brief',
  'project_session_raw',
] as const

export const NOTE_TAG = 'history-note'

interface LeftOut {
  turns: number
  bytes: number
  from: string | null
  to: string | null
  /** Where the history above starts in the log: line number and entry uuid. */
  line: number | null
  uuid: string | null
}

const when = (ts: string | null) =>
  ts && /^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(ts) ? `${ts.slice(0, 16).replace('T', ' ')} UTC` : null

/** The end section: where the joining engine finds what the block leaves out. */
function historyNote(id: string, engine: AgentEngineId, left: LeftOut | null, delta = false): string {
  const tools = HISTORY_TOOLS.map((t) => `${engineDescriptor(engine).mcpToolPrefix}${t}`)
  const period = left?.from && left.to ? ` from ${left.from} to ${left.to}` : ''
  const omitted = !left
    ? delta
      ? 'Nothing is left out: the history above is everything since your last turn.'
      : 'Nothing is left out: the history above is the whole conversation so far.'
    : left.turns > 0
      ? `Not shown above: ${left.turns} earlier turns (about ${Math.ceil(left.bytes / 1024)} KB)${period}; only the user's requests from them are listed.`
      : `Not shown above: about ${Math.ceil(left.bytes / 1024)} KB cut from the start of the turns above.`
  const plain = [
    `<${NOTE_TAG}>`,
    `Conversation id: ${id}`,
    omitted,
    `Tools that read the whole conversation, as you call them: ${tools.join(', ')}.`,
    `To recall a detail that is not shown here, search for it with session_id "${id}" and read around the hit with from_index instead of guessing.`,
    `</${NOTE_TAG}>`,
  ].join('\n')
  if (!left || left.turns === 0 || left.line === null) return plain
  // With a pointer to where the history above starts. The note keeps the
  // size bound of the plain one (noteBound), so the history keeps its budget
  // and its bytes; a pointer that does not fit drops the uuid, then itself.
  const bound = noteBound(id, engine)
  for (const entry of left.uuid ? [` (entry ${left.uuid})`, ''] : ['']) {
    const text = [
      `<${NOTE_TAG}>`,
      `Conversation id: ${id}`,
      omitted,
      `Chat tools, as you call them: ${tools.join(', ')}.`,
      `Not shown: search session_id "${id}", or read the lines before line ${left.line}${entry} with from_index; never guess.`,
      `</${NOTE_TAG}>`,
    ].join('\n')
    if (bytes(text) <= bound) return text
  }
  return plain
}

/** Largest note for this id and engine (any counts and dates). */
const noteBound = (id: string, engine: AgentEngineId) =>
  bytes(
    historyNote(id, engine, {
      turns: 99_999_999,
      bytes: 99_999_999 * 1024,
      from: '0000-00-00 00:00 UTC',
      to: '0000-00-00 00:00 UTC',
      line: null,
      uuid: null,
    }),
  )

interface KeptTurn extends HandoffTurn {
  index: number
  /** Log line of the turn's first entry, and that entry's uuid. */
  line: number
  uuid: string | null
  /** Timestamp of the turn's first entry. */
  ts: string | null
  /** turnBytes once the turn is complete; null while it may still grow. */
  size: number | null
  /** turnBytes so far, kept up to date while the turn grows. */
  running: number
}

/**
 * Everything the block needs from a conversation of any length, collected one
 * entry at a time: the newest turns (as many as can appear verbatim, plus the
 * one before them), the earlier user requests as far as their list can reach,
 * and counts. Memory stays near the budget whatever the transcript size; the
 * result is the one `transcriptTurns` + the whole-list build would give.
 *
 * The state is plain data (`snapshot`/`restore`): the conversation digest
 * (transcript-digest.ts) keeps it next to the log, so a switch reads only what
 * was appended since.
 */
export interface DigestState {
  budget: number
  total: number
  users: number
  doneBytes: number
  keptDone: number
  kept: KeptTurn[]
  requests: Array<{ index: number; line: string }>
  requestBytes: number
  switches?: Array<{ index: number; line: string; uuid?: string | null }>
  tracked?: AgentIdentity | null
  toolNames: Array<[string, string]>
  firstTs: string | null
  droppedTs: string | null
}

/** Tool call ids remembered for naming their results. A result names a call
 *  made shortly before it; the cap keeps the state small for any length. */
const TOOL_NAMES_CAP = 4096

export class TurnDigest {
  total = 0
  users = 0
  /** Sum of turnBytes of completed turns. */
  private doneBytes = 0
  /** Sum of sizes of the completed turns in `kept`. */
  private keptDone = 0
  kept: KeptTurn[] = []
  /** "- <request>" lines of the first user turns, while their list can use them. */
  requests: Array<{ index: number; line: string }> = []
  private requestBytes = 0
  /** Compact summary lines of every engine/model switch, kept across budget trims. */
  switches: Array<{ index: number; line: string; uuid?: string | null }> = []
  private tracked: AgentIdentity | null = null
  private toolNames = new Map<string, string>()
  /** Timestamps of the first turn and of the last turn dropped from `kept`. */
  firstTs: string | null = null
  droppedTs: string | null = null

  constructor(readonly budget: number) {}

  snapshot(): DigestState {
    return {
      budget: this.budget,
      total: this.total,
      users: this.users,
      doneBytes: this.doneBytes,
      keptDone: this.keptDone,
      kept: this.kept.map((t) => ({ ...t })),
      requests: this.requests.slice(),
      requestBytes: this.requestBytes,
      switches: this.switches.slice(),
      tracked: this.tracked ? { ...this.tracked } : null,
      toolNames: [...this.toolNames],
      firstTs: this.firstTs,
      droppedTs: this.droppedTs,
    }
  }

  static restore(s: DigestState): TurnDigest {
    const d = new TurnDigest(s.budget)
    d.total = s.total
    d.users = s.users
    d.doneBytes = s.doneBytes
    d.keptDone = s.keptDone
    d.kept = s.kept.map((t) => ({ ...t }))
    d.requests = s.requests.slice()
    d.requestBytes = s.requestBytes
    d.switches = (s.switches ?? []).slice()
    d.tracked = s.tracked ? { ...s.tracked } : null
    d.toolNames = new Map(s.toolNames)
    d.firstTs = s.firstTs
    d.droppedTs = s.droppedTs
    return d
  }

  clone(): TurnDigest {
    return TurnDigest.restore(this.snapshot())
  }

  /** Timestamp of turn `index` when the digest still knows it. */
  tsOf(index: number): string | null {
    if (index === 0) return this.firstTs
    const first = this.kept[0]
    if (!first || index < first.index - 1) return null
    if (index === first.index - 1) return this.droppedTs
    return this.kept[index - first.index]?.ts ?? null
  }

  /** Feed one entry; `line` is its line in the log. */
  add(e: JsonlEntry, line = 0): void {
    const pieces = entryPieces(e, this.toolNames, this.tracked)
    while (this.toolNames.size > TOOL_NAMES_CAP) this.toolNames.delete(this.toolNames.keys().next().value!)
    const isSwitch = isSwitchEntry(e)
    for (const piece of pieces) {
      const t = piece.text.trim()
      if (!t) continue
      const last = this.kept[this.kept.length - 1]
      if (
        last &&
        last.size === null &&
        piece.role !== 'system' &&
        last.role === piece.role &&
        last.author === piece.author
      ) {
        last.text += `\n${t}`
        last.running += bytes(t) + 1
        continue
      }
      if (last) this.complete(last)
      const ts = typeof e.timestamp === 'string' ? e.timestamp : null
      if (this.total === 0) this.firstTs = ts
      const uuid = typeof (e as { uuid?: unknown }).uuid === 'string' ? (e as { uuid: string }).uuid : null
      const index = this.total++
      if (isSwitch) {
        this.switches.push({ index, line: `- ${formatSwitchCompact(e, this.tracked)}`, uuid })
      }
      this.kept.push({
        role: piece.role,
        text: t,
        ...(piece.author ? { author: piece.author } : {}),
        index,
        line,
        uuid,
        ts,
        size: null,
        running: turnBytes({ role: piece.role, text: t, ...(piece.author ? { author: piece.author } : {}) }),
      })
      if (piece.role === 'user') this.users++
      this.trim()
    }
    this.tracked = updateTrackedAgent(this.tracked, e)
  }

  private complete(t: KeptTurn): void {
    if (t.size !== null) return
    t.size = t.running
    this.doneBytes += t.size
    this.keptDone += t.size
    if (t.role === 'user' && this.requestBytes <= this.budget) {
      const line = `- ${preview(t.text, 200)}`
      this.requests.push({ index: t.index, line })
      this.requestBytes += bytes(line) + 1
    }
  }

  /** Drop the oldest kept turn while the newer ones alone exceed the budget:
   *  they are all the verbatim part can hold, and the dropped turn could at
   *  most have been the one before them, which is kept. */
  private trim(): void {
    const open = this.kept[this.kept.length - 1]
    const growing = open && open.size === null ? open.running : 0
    while (this.kept.length > 1 && this.keptDone + growing - this.kept[0]!.size! > this.budget) {
      const dropped = this.kept.shift()!
      this.keptDone -= dropped.size!
      this.droppedTs = dropped.ts
    }
  }

  finish(): this {
    const last = this.kept[this.kept.length - 1]
    if (last) this.complete(last)
    this.trim()
    return this
  }

  /** Rendered size of the whole conversation (renderTurns of every turn). */
  fullBytes(): number {
    return this.total === 0 ? 0 : this.doneBytes - 2
  }
}

function requestList(d: TurnDigest, start: number, maxBytes: number): string {
  const before = d.kept.filter((t) => t.index >= start && t.role === 'user').length
  const userCount = d.users - before
  const out: string[] = []
  let used = 0
  for (const { index, line } of d.requests) {
    if (index >= start || out.length === userCount) break
    // Room for the "… N more" line stays.
    if (used + bytes(line) + 1 > maxBytes - 24) break
    out.push(line)
    used += bytes(line) + 1
  }
  if (out.length < userCount) out.push(`- … ${userCount - out.length} more`)
  return `Earlier in the conversation (${start} turns, not included in full) the user asked:\n${out.join('\n')}`
}

function earlierSummary(d: TurnDigest, start: number, maxBytes: number): string {
  const swLines = d.switches.filter((s) => s.index < start).map((s) => s.line)
  const swBlock = swLines.length ? `Earlier engine/model switches:\n${swLines.join('\n')}` : ''
  const swBytes = swBlock ? bytes(swBlock) + 2 : 0
  const reqRoom = Math.max(0, maxBytes - swBytes)
  const reqBlock = reqRoom > 40 ? requestList(d, start, reqRoom) : ''
  return [swBlock, reqBlock].filter(Boolean).join('\n\n')
}

export function fromDigest(digest: TurnDigest, source: HandoffSource, total: number): Handoff | null {
  let d = digest
  // The record is added only when the digest has not read it: wherever it
  // stands in the read entries, and also once budget trims dropped its turn.
  const markerId = source.switchMarker?.uuid
  const markerRead =
    !!markerId && (d.switches.some((s) => s.uuid === markerId) || d.kept.some((t) => t.uuid === markerId))
  if (source.switchMarker && !markerRead) {
    d = digest.clone()
    d.add(source.switchMarker)
    d.finish()
  }
  if (d.total === 0) return null
  const kept = d.kept
  const target = source.target
  const names = [...new Set(source.engines ?? [source.engine])].map(engineDisplayName)
  const latest = `${engineDisplayName(source.engine)}${source.model ? ` (${source.model})` : ''}`
  const head = (
    source.earlier
      ? [
          `<${CONTEXT_TAG}>`,
          `Bridge note, not written by the user: the earlier part of this conversation, held with`,
          `${names.join(' and ')}, too long to be given in full. Keep its facts, decisions and open tasks.`,
          'Earlier assistant replies carry the engine and model that wrote them; do not attribute them to yourself.',
          'Tool results are abbreviated; re-read files or re-run commands when you need their current content.',
          'The newest turns follow it in full.',
          '<conversation-history>',
        ]
      : source.delta
        ? [
            `<${CONTEXT_TAG}>`,
            `Bridge note, not written by the user: while you were away, the user continued this conversation with`,
            `${names.join(' and ')}. Engine previously selected: ${latest}. Below is everything since your last`,
            'turn; keep its facts, decisions and open tasks. Earlier assistant replies carry the engine and model',
            'that wrote them; do not attribute them to yourself. Tool results are abbreviated; re-read files or',
            "re-run commands when you need their current content. Then answer the user's message above.",
            '<conversation-history>',
          ]
        : [
            `<${CONTEXT_TAG}>`,
            `Bridge note, not written by the user: you are joining a conversation the user is having with`,
            `${names.join(' and ')}. Engine previously selected: ${latest}. Keep its facts, decisions and open`,
            'tasks, and do not greet the user as if the conversation were new. Earlier assistant replies carry the',
            'engine and model that wrote them; do not attribute them to yourself. Tool results are abbreviated;',
            "re-read files or re-run commands when you need their current content. Then answer the user's message above.",
            '<conversation-history>',
          ]
  ).join('\n')
  const foot = `</conversation-history>`
  const end = `</${CONTEXT_TAG}>`
  // The history gets the whole budget but the frame and the largest note.
  const budget = Math.max(
    1_000,
    total - bytes(head) - bytes(foot) - bytes(end) - noteBound(source.conversationId, target) - 4,
  )
  let body: string
  let shortened = false
  let omitted: LeftOut | null = null
  if (d.fullBytes() <= budget) {
    body = renderTurns(kept)
  } else {
    shortened = true
    const recentBudget = Math.floor(budget * RECENT_SHARE)
    // The newest turns that fit the share (the newest one always).
    let used = 0
    let i = kept.length
    while (i > 0) {
      const size = kept[i - 1]!.size!
      if (used + size > recentBudget && i < kept.length) break
      used += size
      i--
    }
    let start = i < kept.length ? kept[i]!.index : d.total
    let recent = renderTurns(kept.slice(i))
    // The turn before them did not fit whole (a pasted log, a long answer):
    // its end goes in with the room left — the end of a paste is usually what
    // the conversation went on about.
    const left = recentBudget - bytes(recent) - 2
    if (start > 0 && left > 1_000) {
      const prev = kept[i - 1]!
      const keep = left - 80
      const cut = bytes(prev.text) - keep
      const prefix = label(prev.role, prev.author)
      const headLabel = prefix ? `${prefix}: ` : ''
      recent = `${headLabel}[… first ${cut} bytes cut …]${tailBytes(prev.text, keep)}${recent ? `\n\n${recent}` : ''}`
      start--
    }
    // One newest turn can exceed the share alone (a pasted log): keep its end.
    if (bytes(recent) > recentBudget) {
      const cut = bytes(recent) - recentBudget
      recent = `[… ${cut} bytes cut …]${tailBytes(recent, recentBudget)}`
    }
    // The request list gets what the recent turns left (its header and the
    // separator take ~150 bytes); should anything still overflow, the oldest
    const room = Math.max(0, budget - bytes(recent) - 150)
    const earlier =
      start > 0 && room > 0 ? `${earlierSummary(d, start, room)}\n\n--- The most recent turns, verbatim ---\n\n` : ''
    body = tailBytes(`${earlier}${recent}`, budget)
    const first = kept.find((t) => t.index === start) ?? null
    omitted = {
      turns: start,
      bytes: Math.max(0, d.fullBytes() - bytes(recent)),
      from: start > 0 ? when(d.tsOf(0)) : null,
      to: start > 0 ? when(d.tsOf(start - 1)) : null,
      line: first?.line ?? null,
      uuid: first?.uuid ?? null,
    }
  }
  const text = [head, body, foot, historyNote(source.conversationId, target, omitted, source.delta), end].join('\n')
  return { text, turns: d.total, shortened }
}

/** The hidden block a joining engine gets with its first user turn; null for
 *  a conversation without turns. At most `budgetBytes` UTF-8 bytes. */
export function buildHandoff(
  entries: readonly JsonlEntry[],
  source: HandoffSource,
  options: { budgetBytes?: number } = {},
): Handoff | null {
  const budget = blockBudget(options)
  const d = new TurnDigest(budget)
  entries.forEach((e, line) => d.add(restoreHistoryMessage(e, source.messageFileRoots), line))
  return fromDigest(d.finish(), source, budget)
}

/** Lines of a transcript handed to the digest per event-loop turn. */
const READ_CHUNK_BYTES = 1024 * 1024

/**
 * `buildHandoff` of a transcript file, read in chunks with the event loop
 * free between them: a long conversation is neither held in memory nor parsed
 * in one blocking pass (a shared server answers every other user meanwhile).
 * A missing file is an empty conversation; a torn line is skipped. Reads the
 * whole log: a switch uses the conversation digest (transcript-digest.ts),
 * which reads only what was appended since its last checkpoint.
 */
export async function readHandoff(
  file: string,
  source: HandoffSource,
  options: {
    budgetBytes?: number
    /** Byte offset of the first line to read (a delta: what came after it). */
    from?: number
    /** Exclusive byte boundary captured by the switch plan. */
    to?: number
    /** Log line number of the line at `from` (the note points by line). */
    firstLine?: number
    /** Entries left out (the joining session's own, continuation.ts foreignTo). */
    skip?: (entry: JsonlEntry) => boolean
  } = {},
): Promise<Handoff | null> {
  const budget = blockBudget(options)
  const d = new TurnDigest(budget)
  let fh: fs.promises.FileHandle
  try {
    fh = await fs.promises.open(file, 'r')
  } catch {
    return fromDigest(d.finish(), source, budget)
  }
  try {
    const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES)
    let pos = options.from ?? 0
    let carry: Buffer[] = []
    let line = options.firstLine ?? 0
    const take = (raw: Buffer) => {
      const n = line++
      const text = raw.toString('utf8')
      if (!text.trim()) return
      try {
        const entry = JSON.parse(text) as JsonlEntry
        if (!options.skip?.(entry)) d.add(restoreHistoryMessage(entry, source.messageFileRoots), n)
      } catch {
        /* torn line */
      }
    }
    while (pos < (options.to ?? Infinity)) {
      const length = Math.min(READ_CHUNK_BYTES, (options.to ?? Infinity) - pos)
      const { bytesRead } = await fh.read(buf, 0, length, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      let from = 0
      for (let nl = buf.indexOf(10, 0); nl !== -1 && nl < bytesRead; nl = buf.indexOf(10, from)) {
        const piece = buf.subarray(from, nl)
        take(carry.length ? Buffer.concat([...carry, piece]) : piece)
        carry = []
        from = nl + 1
      }
      if (from < bytesRead) carry.push(Buffer.from(buf.subarray(from, bytesRead)))
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (carry.length) take(Buffer.concat(carry))
  } finally {
    await fh.close()
  }
  return fromDigest(d.finish(), source, budget)
}
