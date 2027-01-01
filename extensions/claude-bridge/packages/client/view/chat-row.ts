import type { NavigationPanel } from '@kamin/bridge-submissions'
import type { CompactMetadata, ContentBlock as ModelBlock, EntryAttachment, JsonlEntry } from '../session/transcript-model.js'
import type { TurnRetry } from './turn-retry.js'

type AnyKey<U> = U extends unknown ? keyof U : never
type FieldOf<U, K extends PropertyKey> = U extends unknown ? (K extends keyof U ? U[K] : never) : never

/** The transcript model's block (session/transcript-model.ts) as the
 *  renderer reads it: any of its kinds, each field of any kind optional, so a
 *  view reads a block without narrowing it first. Only the render annotations
 *  below are the renderer's own; every block kind and field comes from the model. */
export type ChatBlock = { type: ModelBlock['type'] } & {
  [K in Exclude<AnyKey<ModelBlock>, 'type' | 'input' | 'content'>]?: FieldOf<ModelBlock, K>
} & {
  input?: any
  content?: string | ChatBlock[]
  /** Render copy only: how long the model thought for this block (its row's
   *  `thinkingDurationMs`), carried onto the block when rows are merged. */
  durationMs?: number | undefined
  thinkingExpanded?: boolean | undefined
  /** Claude progress shown as prose. Only summaries carry a visible label. */
  progressSummary?: boolean
  /** Set by trimHeavyToolResults when a fat tool_result body was truncated
   *  in-memory: the ORIGINAL char count, so the "N chars" label stays honest
   *  even though `content` now holds only a prefix. Absent = untrimmed. */
  _fullLen?: number
}

export interface MessageUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

export interface ChatRowMessage {
  /** Anthropic message id (msg_*) — used by streaming dedup. */
  id?: string
  role?: string
  content?: ChatBlock[] | string
  model?: string
  usage?: MessageUsage
  stop_reason?: string | null
}

/** `| undefined`: a view makes its copy of a row without the field. */
export interface ChatRow extends Pick<JsonlEntry, 'sentAsFile' | 'attachmentKinds' | 'bridgeMaintenance'> {
  navigation?: NavigationPanel | undefined
  /** Engine supplied by the transcript normalizer or local reply; legacy Claude entries omit it. */
  engine?: string | undefined
  /** Previous engine and model recorded on `system/engine_switch` markers. */
  fromEngine?: string
  fromModel?: string | null
  localCommand?: boolean
  /** A sent message whose delivery Bridge could not confirm: it is shown at the
   *  time it was sent, among the stored rows, not as the newest one. */
  unconfirmedSubmission?: boolean
  /** Last known store position before a locally accepted message. */
  submissionAfterOrd?: number
  localResponseKind?: 'session-help' | undefined
  localResponseTitle?: string | undefined
  submissionId?: string
  type: string
  uuid?: string
  /** parentUuid→uuid chain — used by orderEntries to keep a child after its
   *  parent, and by activeBranchIds for the active-branch membership set. */
  parentUuid?: string | null
  /** Server reverse-replay ordinal (monotonic per process); fallback
   *  for rows without timestamps/positions. Absent on live streaming stubs. */
  _ord?: number
  /** Stable byte offset in the session JSONL file (absent on legacy rows). */
  _pos?: number
  _posEnd?: number
  /** No record of the chat lies between this byte and `_pos`. */
  _since?: number
  timestamp?: string | undefined
  message?: ChatRowMessage
  /** For system entries */
  content?: string
  subtype?: string
  level?: string
  /** The CLI's own record of the failure this line of the server tells about. */
  hookRecord?: string
  /** A turn cut by a server restart: what Retry sends again. */
  retry?: TurnRetry
  interruptedPreview?: { id: string; text: string; question: string; engine?: string }
  /** For assistant entries */
  model?: string
  usage?: MessageUsage
  /** True when the CLI aborted this assistant response mid-stream. */
  isAbortedMidStream?: boolean
  /** CLI thinking display mode for this assistant row; `"updates"` = the TUI
   *  prints the thinking text as visible narration (INC-2026-0063). */
  thinkingDisplay?: string
  /** CLI: how long the model thought for this row's thinking block. */
  thinkingDurationMs?: number
  thinkingExpanded?: boolean | undefined
  isSidechain?: boolean
  /** Owning teammate/subagent for a sidechain STREAM stub — the CLI's
   *  `x-claude-code-agent-id` (`<name>-<n>@<team>`), stamped by the MITM. Lets the
   *  Agents panel / fullscreen route a live stream to that agent. Sidechain
   *  streaming stubs only. */
  subagentId?: string
  /** For result entries */
  result?: string
  cost_usd?: number
  duration_ms?: number
  /** CLI system/turn_duration elapsed time. */
  durationMs?: number | undefined

  // Renderer-side runtime annotations set by JsonlViewer / ToolGroup logic.
  // Optional so wire-format entries from the watcher don't need to carry
  // them. Keeping the interface flat (vs N discriminated unions) is a
  // pragmatic trade — see refactor plan stage B3.
  isCompactSummary?: boolean
  isMeta?: boolean
  /** ChatGPT, Antigravity: times (ms) the chat waited for the person since its previous row. */
  userWaits?: Array<[from: number, to: number]>
  compactMetadata?: CompactMetadata
  interruptedByUser?: boolean | undefined
  skippedByUser?: boolean | undefined
  attachment?: EntryAttachment
  /** Tool-burst pseudo-entry: collapses N consecutive tool_use turns into
   *  one card. JsonlViewer fills this when grouping. */
  _groupEntries?: ChatRow[]

  /** True when this entry is being streamed live from MITM proxy SSE.
   *  Renderer shows a blinking cursor + skips tool-burst grouping while
   *  set. Replaced by the real JSONL entry once watcher delivers it. */
  __streaming?: boolean
  /** Index of the currently-active content block for cursor placement. */
  __streamingActiveBlock?: number | undefined
  /** Live marker of the CLI's compaction request (no content): drives the
   *  Compacting indicator, never stored as a chat row. */
  __compaction?: boolean
  /** About how many tokens of the summary are written; an older server does not say. */
  __compactionTokens?: number
  __imageGeneration?: boolean
  /** Client-stamped time the streaming stub was first seen (ms epoch). Used by
   *  the TTL sweep to retire an orphaned stub whose canonical entry never came. */
  __streamStartedAt?: number
  /** Newest canonical CLI timestamp (ms) in the store when this stub first
   *  appeared. Stubs always sort last, so a successor turn is recognised by a
   *  later timestamp, not by position (stubSuperseded). */
  __streamAnchorTs?: number
  /** Every source uuid FOLDED into this entry. The CLI splits one model turn into
   *  N JSONL rows sharing a message.id but each with its OWN uuid; appendJsonlEntries
   *  merges them into one entry (whose `.uuid` is only the LAST one) and adds every
   *  uuid to the dedup `seen` set. Trim must forget ALL of them, not just `.uuid`,
   *  or the non-surviving uuids stay in `seen` forever and a re-replay drops those
   *  content blocks as duplicates — the middle-of-chat data-loss gap. */
  __uuids?: string[]
  /** Original canonical rows, retained to merge out-of-order content blocks. */
  __assistantParts?: ChatRow[] | undefined

  // Optional API-error subtype fields (rendered in SystemEntry.ApiErrorBlock).
  retryInMs?: number
  retryAttempt?: number
  maxRetries?: number
  cause?: { code?: string; path?: string; [k: string]: unknown }
  isApiErrorMessage?: boolean
  error?: string | { type?: string; cause?: { code?: string; path?: string; [k: string]: unknown } }
  // system/model_fallback: the CLI switched models mid-session (e.g. Opus→Sonnet
  // under load). Carries a human `content` line plus the two model ids.
  originalModel?: string
  fallbackModel?: string
  // The Agent/Task tool's structured result (a sibling of `message` on the user
  // entry that carries the tool_result). Field names verified on real 2.1.x
  // transcripts (cc81c65d); the agent tiles read the completion summary from it.
  // Loose bag — only the fields the tiles use are typed.
  toolUseResult?: {
    status?: string
    agentType?: string
    agentId?: string
    totalTokens?: number
    totalToolUseCount?: number
    totalDurationMs?: number
    /** The model the spawn resolved (may differ from the one requested). */
    resolvedModel?: string
    [k: string]: unknown
  }
}
