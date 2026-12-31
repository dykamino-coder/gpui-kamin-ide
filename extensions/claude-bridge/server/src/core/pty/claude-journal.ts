// Materialize portable turns for Claude --resume while the CLI is stopped.
// Keep Claude's own tool IDs and the last real record's session envelope.
// Completed assistant turns carry estimated context usage for compaction.
// Preserve explicit aborts, drop a torn tail and skip UUIDs already written.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { recordUuid } from '../conversation/record-uuid'
import { present as filePresent } from '../utils/file-state'
import { nativeMedia } from '../conversation/media'
import path from 'node:path'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import * as accounting from '@kamin/bridge-contracts/engine-accounting'
import type { ContinuationContext, ConversationContinuation } from '../conversation/continuation'
import { isOpaqueCompaction, isTurnEntry } from '../conversation/turn-entries'
import { CLAUDE_DELIVERY_BUDGET, estimateTokens } from './claude-tokens'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { claudeImageContext } from './claude-image-context'
import { portableTurns } from '../conversation/portable-turns'
import type { LogItem } from '../conversation/log-read'
import { DEFAULT_SESSION_MODEL } from '../config'
import { claudeContent } from './claude-content'
import { appendJournal, checkpointJournal, readJournalCursor } from './claude-journal-cursor'
import { heldNoticesPath, isNotice, readHeldNotices, splitHeldNotices, writeHeldNotices } from './claude-held-notices'

const ENGINE = 'claude' as const
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

export { recordUuid }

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
  opaque?: true
  meta?: boolean
  content: string | ContentBlock[]
}

/** The turns of the log items for Claude, each with its record's uuid
 *  (derived from the turn's key, portable-turns.ts). */
function claudeTurns(items: readonly LogItem[], earlier: string | undefined): Turn[] {
  return portableTurns(items, ENGINE, { callId: toolUseId, ...(earlier ? { earlier } : {}) }).map((t) => ({
    uuid: recordUuid(t.key),
    timestamp: t.entry?.timestamp ?? new Date().toISOString(),
    role: t.role,
    ...(t.meta ? { meta: true } : {}),
    ...(t.entry && isOpaqueCompaction(t.entry) ? { opaque: true as const } : {}),
    content: claudeContent(t.content),
  }))
}

/** Chain the turns into records of the session: each onto the one before,
 *  assistant records with the context size at them as their usage. */
function records(turns: readonly Turn[], ctx: JournalContext): JsonlEntry[] {
  const out: JsonlEntry[] = []
  let parent = ctx.parent
  let context = ctx.context ?? 0
  for (const turn of turns) {
    const own = estimateTokens(turn.content)
    const row = {
      parentUuid: parent,
      isSidechain: false,
      userType: 'external',
      ...(ctx.entrypoint ? { entrypoint: ctx.entrypoint } : {}),
      cwd: ctx.cwd,
      sessionId: ctx.sessionId,
      ...(ctx.version ? { version: ctx.version } : {}),
      ...(ctx.gitBranch !== undefined ? { gitBranch: ctx.gitBranch } : {}),
      type: turn.role,
      // Real transferred user prompts omit `isMeta` so Claude CLI shows them in
      // its console; synthetic switch/attribution/boundary notes set `isMeta: true`
      // so the model sees them without rendering user bubbles in CLI or chat.
      ...(turn.role === 'user'
        ? {
            ...(turn.meta ? { isMeta: true } : {}),
            promptId: `${accounting.BRIDGE_PROMPT_ID_PREFIX}${digest(turn.uuid).slice(0, 24)}`,
          }
        : {}),
      uuid: turn.uuid,
      timestamp: turn.timestamp,
      message:
        turn.role === 'user'
          ? { role: 'user', content: turn.content }
          : {
              id: `${accounting.BRIDGE_MESSAGE_ID_PREFIX}${digest(turn.uuid).slice(0, 24)}`,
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
    } as JsonlEntry
    const imported = claudeImageContext(row)
    if (imported) out.push(...imported)
    else out.push(row)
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

/** The envelope of the conversation's Claude records, when any are in it. */
function factsIn(items: readonly LogItem[]): Facts {
  const facts: Facts = {}
  for (let i = items.length - 1; i >= 0; i--) {
    const e = items[i]!.entry
    if (isTurnEntry(e) && accounting.lineEngine(e) === ENGINE) factsOf(e, facts)
  }
  return facts
}

export const claudeContinuation: ConversationContinuation = {
  openWrite: 'restart',
  budget: CLAUDE_DELIVERY_BUDGET,
  async sync(target, items, context: ContinuationContext) {
    const file = nativeTranscriptPath(target)!
    if (!filePresent(file)) return { kind: 'fallback', reason: 'native_sync_failed', detail: 'transcript missing' }
    const notices = readHeldNotices(file)
    const turns = claudeTurns(await nativeMedia(items, context), context.earlier)
    // Even reading the cursor can repair the native tail. A notice never needs it.
    const state = turns.every(isNotice) ? null : await readJournalCursor(file)
    const present = new Set(state?.uuids)
    const fresh = turns.filter((t) => !present.has(t.uuid))
    const pending = new Set(fresh.map((t) => t.uuid))
    const before = notices.filter((t) => !present.has(t.uuid) && !pending.has(t.uuid))
    const { written, held } = splitHeldNotices([...before, ...fresh])
    if (!state || !written.length) {
      if (held.length !== notices.length || held.some((t, i) => t.uuid !== notices[i]?.uuid))
        writeHeldNotices(file, held)
      return { kind: 'delivered' }
    }
    const seen = factsIn(items)
    const lines = records(written, {
      sessionId: target.nativeId,
      cwd: state.facts.cwd ?? target.settingsDir,
      version: state.facts.version ?? seen.version,
      gitBranch: state.facts.gitBranch ?? seen.gitBranch,
      entrypoint: state.facts.entrypoint ?? seen.entrypoint,
      model: target.model ?? DEFAULT_SESSION_MODEL,
      parent: state.parent,
      context: state.context,
    })
    await appendJournal(file, lines, state)
    checkpointJournal(file, state, lines)
    writeHeldNotices(file, held)
    return { kind: 'delivered' }
  },
  async seed(target, items, context: ContinuationContext) {
    const nativeId = randomUUID()
    const seen = factsIn(items)
    const turns = claudeTurns(await nativeMedia(items, context), context.earlier)
    const { written, held } = splitHeldNotices(turns, true)
    const lines = records(written, {
      sessionId: nativeId,
      cwd: target.settingsDir,
      version: seen.version,
      gitBranch: seen.gitBranch,
      entrypoint: seen.entrypoint,
      model: target.model ?? DEFAULT_SESSION_MODEL,
      parent: null,
    })
    if (lines.length === 0) return { kind: 'fallback', reason: 'native_seed_failed', detail: 'no turns to write' }
    const file = nativeTranscriptPath({ settingsDir: target.settingsDir, nativeId })!
    await appendJournal(file, lines)
    writeHeldNotices(file, held)
    return { kind: 'seeded', nativeId }
  },
  async discard(target) {
    const file = nativeTranscriptPath(target)!
    for (const f of [file, `${file}.bridge-sync.json`, heldNoticesPath(file)]) fs.rmSync(f, { force: true })
    try {
      fs.rmdirSync(path.dirname(file)) // only when nothing else is in it
    } catch {
      /* not empty, or gone */
    }
  },
}
