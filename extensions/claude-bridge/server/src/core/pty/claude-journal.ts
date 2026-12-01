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
// chains. A call to a tool Claude does not have becomes assistant text.
//
// The records follow the shape this server parses Claude transcripts into
// (shared/jsonl-types.ts JsonlEntry, gated per CLI version in
// CLAUDE_CODE_COMPATIBILITY.md): the round trip — written here, read back by
// the segment pump — gives the same turns (claude-journal.test.ts). Assistant
// records are finished Messages API turns (`msg_` id, a stop reason), as the
// resume repair (jsonl-repair.ts) and the CLI's previous_message_id require.

import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { AgentEngineId } from '../../shared/agent-events'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import type { ConversationContinuation } from '../conversation/continuation'
import { isTurnEntry } from '../conversation/continuation'
import { nativeTranscriptPath } from '../conversation/conversation'
import { lastUuidIn, type LogItem } from '../conversation/unified-log'
import { gatewayToolFor } from '../engine/engines'
import { withoutContextBlocks } from '../engine/handoff'
import { DEFAULT_SESSION_MODEL } from '../config'
import { repairTranscriptForResume } from './session-resume-helpers'

const ENGINE: AgentEngineId = 'claude'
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

export interface JournalContext {
  sessionId: string
  cwd: string
  /** CLI version the transcript was written by; omitted when unknown. */
  version?: string
  /** The Claude model this session continues on (the assistant records'). */
  model: string
  /** The record the first written one chains onto. */
  parent: string | null
}

function text(content: string | ContentBlock[]): string {
  if (typeof content === 'string') return content
  return content
    .map((b) => (b.type === 'text' ? b.text : b.type === 'tool_result' ? text(b.content) : `[${b.type}]`))
    .join('\n')
}

/** Claude transcript records for the log items. A tool call whose result the
 *  items do not hold (a turn cut by the switch) is left out. */
export function claudeRecords(items: readonly LogItem[], ctx: JournalContext): JsonlEntry[] {
  const answered = new Set<string>()
  const results = new Set<string>()
  for (const { entry } of items)
    if (isTurnEntry(entry) && Array.isArray(entry.message?.content))
      for (const b of entry.message.content) if (b.type === 'tool_result') results.add(b.tool_use_id)
  // Calls Claude has no tool for: their result is told as text, like the call.
  const asText = new Map<string, string>()
  const out: JsonlEntry[] = []
  let parent = ctx.parent
  const push = (entry: JsonlEntry, type: 'user' | 'assistant', content: string | ContentBlock[]) => {
    const uuid = recordUuid(entry.uuid)
    const record: JsonlEntry = {
      parentUuid: parent,
      isSidechain: false,
      userType: 'external',
      cwd: ctx.cwd,
      sessionId: ctx.sessionId,
      ...(ctx.version ? { version: ctx.version } : {}),
      type,
      uuid,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      message:
        type === 'user'
          ? { role: 'user', content }
          : {
              id: `msg_bridge_${digest(uuid).slice(0, 24)}`,
              type: 'message',
              role: 'assistant',
              model: ctx.model,
              content: content as ContentBlock[],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage: { input_tokens: 0, output_tokens: 0 },
            },
    }
    out.push(record)
    parent = uuid
  }
  for (const { entry } of items) {
    if (!isTurnEntry(entry) || entry.isMeta) continue
    const content = entry.message?.content
    if (content === undefined) continue
    if (typeof content === 'string') {
      const own = withoutContextBlocks(content).trim()
      if (own)
        push(
          entry,
          entry.type as 'user' | 'assistant',
          entry.type === 'assistant' ? [{ type: 'text', text: own }] : own,
        )
      continue
    }
    const blocks: ContentBlock[] = []
    for (const b of content) {
      if (b.type === 'text') {
        const own = withoutContextBlocks(b.text).trim()
        if (own) blocks.push({ type: 'text', text: own })
      } else if (b.type === 'tool_use' && b.id && results.has(b.id)) {
        const name = gatewayToolFor(b.name, ENGINE)
        if (name) {
          answered.add(b.id)
          blocks.push({ type: 'tool_use', id: toolUseId(b.id), name, input: b.input ?? {} })
        } else {
          const call = `[tool ${b.name}] ${JSON.stringify(b.input ?? {})}`
          asText.set(b.id, b.name)
          blocks.push({ type: 'text', text: call })
        }
      } else if (b.type === 'tool_result') {
        if (answered.has(b.tool_use_id))
          blocks.push({ type: 'tool_result', tool_use_id: toolUseId(b.tool_use_id), content: b.content })
        else if (asText.has(b.tool_use_id))
          push(entry, 'assistant', [{ type: 'text', text: `[${asText.get(b.tool_use_id)} result] ${text(b.content)}` }])
      }
      // Thinking of another engine is not Claude's own signed reasoning.
    }
    if (blocks.length === 0) continue
    // A tool result is the user side of the API exchange; the rest keeps its role.
    const role = blocks.some((b) => b.type === 'tool_result') ? 'user' : (entry.type as 'user' | 'assistant')
    push(entry, role, role === 'user' && blocks.every((b) => b.type === 'text') ? text(blocks) : blocks)
  }
  return out
}

/** Last version and cwd recorded in a Claude transcript's tail. */
function transcriptFacts(file: string): { version?: string; cwd?: string } {
  let tail: string
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const size = fs.fstatSync(fd).size
      const buf = Buffer.alloc(Math.min(size, 256 * 1024))
      fs.readSync(fd, buf, 0, buf.length, size - buf.length)
      tail = buf.toString('utf8')
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return {}
  }
  const out: { version?: string; cwd?: string } = {}
  for (const line of tail.split('\n').reverse()) {
    if (out.version && out.cwd) break
    try {
      const e = JSON.parse(line) as JsonlEntry
      if (!out.version && typeof e.version === 'string') out.version = e.version
      if (!out.cwd && typeof e.cwd === 'string') out.cwd = e.cwd
    } catch {
      /* torn or cut line */
    }
  }
  return out
}

/** The CLI version that wrote the conversation's Claude turns, when any did. */
function versionIn(items: readonly LogItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const e = items[i]!.entry as JsonlEntry & { engine?: unknown }
    if (e.engine === undefined && typeof e.version === 'string') return e.version
  }
  return undefined
}

function append(file: string, records: readonly JsonlEntry[]): void {
  if (records.length === 0) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', { mode: 0o600 })
}

export const claudeContinuation: ConversationContinuation = {
  async sync(target, items) {
    const file = nativeTranscriptPath(target)!
    if (!fs.existsSync(file)) return { kind: 'fallback', reason: 'native_sync_failed', detail: 'transcript missing' }
    // The tail is made whole first, as for a resume: the records chain onto
    // the last real entry.
    await repairTranscriptForResume(target.settingsDir, target.nativeId)
    const facts = transcriptFacts(file)
    append(
      file,
      claudeRecords(items, {
        sessionId: target.nativeId,
        cwd: facts.cwd ?? target.settingsDir,
        version: facts.version ?? versionIn(items),
        model: target.model ?? DEFAULT_SESSION_MODEL,
        parent: lastUuidIn(file),
      }),
    )
    return { kind: 'delivered' }
  },
  async seed(target, items) {
    const nativeId = randomUUID()
    const records = claudeRecords(items, {
      sessionId: nativeId,
      cwd: target.settingsDir,
      version: versionIn(items),
      model: target.model ?? DEFAULT_SESSION_MODEL,
      parent: null,
    })
    if (records.length === 0) return { kind: 'fallback', reason: 'native_seed_failed', detail: 'no turns to write' }
    append(nativeTranscriptPath({ settingsDir: target.settingsDir, nativeId })!, records)
    return { kind: 'seeded', nativeId }
  },
}
