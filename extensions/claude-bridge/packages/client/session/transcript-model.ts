import type { AttachmentKind } from '@kamin/bridge-submissions'

// The transcript model: one record per line of a conversation's journal and
// the content blocks of its messages. The server writes it, the SDK and every
// view read it; there is no other copy (@kamin/bridge-contracts/jsonl-types
// re-exports this file). Engines write native transcripts (Claude Code:
// ~/.claude/projects/<slug>/<session-id>.jsonl) that the server keeps in this form.

// ---------------------------------------------------------------------------
// Content blocks inside assistant messages
// ---------------------------------------------------------------------------

export interface ThinkingBlock {
  type: 'thinking'
  thinking: string
  /** Not reasoning: Claude's note on its work between tool calls. */
  narration?: true
}

/** Thinking the provider returned encrypted: kept as is, shown only as present. */
export interface RedactedThinkingBlock {
  type: 'redacted_thinking'
  data: string
}

export interface TextBlock {
  type: 'text'
  text: string
}

export interface ToolUseBlock {
  type: 'tool_use'
  id?: string
  name: string
  input: Record<string, unknown>
}

export interface ToolResultBlock {
  /** The tool returned a launch receipt. A task_notification ends this child. */
  asyncAgentId?: string
  type: 'tool_result'
  tool_use_id: string
  content: string | ContentBlock[]
  is_error?: boolean
}

export interface ImageBlock {
  type: 'image'
  source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string }
}

/** Non-image bytes in a provider's media result. Kept losslessly in the
 * unified journal; native adapters expose an immutable Bridge Read file. */
export interface AttachmentBlock {
  type: 'attachment'
  source: { type: 'base64'; media_type: string; data: string } | { type: 'url'; url: string }
}

/** A tool the model found through tool search, inside a tool result's content. */
export interface ToolReferenceBlock {
  type: 'tool_reference'
  tool_name: string
}

/** The block kinds the model names. A provider can add a kind before this model
 *  does: a reader keeps such a block and shows it by its shape (see the
 *  webview's ContentBlocks), never drops it. */
export type ContentBlock = ThinkingBlock | RedactedThinkingBlock | TextBlock | ToolUseBlock | ToolResultBlock | ImageBlock | AttachmentBlock | ToolReferenceBlock

// ---------------------------------------------------------------------------
// JSONL entry (one line in the .jsonl file)
// ---------------------------------------------------------------------------

/** A compact_boundary's payload. Field names are the CLI's (verified on real
 *  2.1.x transcripts), not the `*TokenCount` guesses that never resolved. */
export interface CompactMetadata {
  /** The native API exposes only an opaque provider payload, not a summary. */
  contextExport?: 'unavailable'
  trigger?: string
  preTokens?: number
  postTokens?: number
  durationMs?: number
  preCompactDiscoveredTools?: string[]
  preservedSegment?: { headUuid?: string; anchorUuid?: string; tailUuid?: string }
  preservedMessages?: number | { anchorUuid?: string; uuids?: string[] }
  cumulativeDroppedTokens?: number
}

/** An `attachment` row's payload; the chat draws a queued prompt and an edited file. */
export interface EntryAttachment {
  type?: string
  /** Blocks when the message carries a pasted picture. */
  prompt?: string | ContentBlock[]
  filename?: string
  snippet?: string
  [k: string]: unknown
}

export interface JsonlEntry {
  /** A row a plugin had the CLI store. */
  pluginRow?: { name?: unknown; data?: unknown }
  /** A system row's weight: 'warning' stays in view, 'error' ends a turn. */
  level?: string
  sentAsFile?: boolean
  /** Display receipt for an echo or success written by Bridge's own command. */
  bridgeMaintenance?: boolean
  /** The trailing lines appended by the composer, in submission order. */
  attachmentKinds?: AttachmentKind[]
  // Core message types render in the viewer.
  // CHAT_STORED_ENTRY_TYPES (packages/client/session/chat-stored-entries.ts)
  // keeps only user/assistant/system/attachment/mode/permission-mode/queue-operation
  // in the chat store; server-side consumers may still read other native types.
  type:
    | 'user'
    | 'assistant'
    | 'system'
    | 'file-history-snapshot'
    | 'attribution-snapshot'
    | 'summary'
    | 'custom-title'
    | 'ai-title'
    | 'last-prompt'
    | 'task-summary'
    | 'tag'
    | 'agent-name'
    | 'agent-color'
    | 'agent-setting'
    | 'mode'
    | 'permission-mode'
    | 'pr-link'
    | 'queue-operation'
    | 'worktree-state'
    | 'content-replacement'
    | 'attachment'
    | 'progress'
    | 'speculation-accept'
    | 'session-owner'
    | 'resume-head-vouch'
    | 'repl-mode'
    | 'derived-from'
    | 'data-flow-records'
    | 'data-flow-incomplete'
  /** What a system row reports (compact_boundary, api_error, ...). */
  subtype?: string
  uuid: string
  parentUuid?: string | null
  isSidechain?: boolean
  /** Origin of a child-agent transcript row or a streamed child reply. */
  agentId?: string
  subagentId?: string
  timestamp?: string
  sessionId?: string
  engine?: string
  conversationId?: string
  usageKind?: 'response' | 'service'
  /** Bridge, on rows it projects (ChatGPT, Antigravity): the times (ms) the chat
   *  waited for the person since its previous row. */
  userWaits?: Array<[from: number, to: number]>
  cwd?: string
  version?: string
  permissionMode?: string
  /** Claude CLI: who typed a user turn (`external` for the person at the CLI). */
  userType?: string

  message?: {
    /** Claude CLI: the Messages API object type of an assistant turn (`message`). */
    type?: string
    role?: string
    content?: string | ContentBlock[]
    model?: string
    id?: string
    stop_reason?: string | null
    stop_sequence?: string | null
    usage?: {
      input_tokens: number
      output_tokens: number
      cache_read_input_tokens?: number
      cache_creation_input_tokens?: number
    }
  }

  // Only on assistant entries
  requestId?: string
  /** True when Claude CLI aborted this response mid-stream. */
  isAbortedMidStream?: boolean
  /** Native thinking observations, absent when the engine supplied none. */
  thinkingDurationMs?: number
  /** Claude CLI: how it shows thinking: `summarized`, `updates` (progress-notes.ts). */
  thinkingDisplay?: string
  thinkingExpanded?: boolean

  // file-history-snapshot
  snapshot?: {
    trackedFileBackups: Record<string, unknown>
    timestamp: string
  }

  // Metadata entry fields (type-dependent; kept loose to avoid 20+ union types)
  leafUuid?: string
  summary?: string
  title?: string
  tag?: string
  agentType?: string
  agentName?: string
  agentColor?: string
  mode?: string
  prNumber?: number
  prUrl?: string
  prRepository?: string

  // Renderer-side runtime annotations — set by JsonlViewer to mark
  // entries as already-handled (compact summary expanded inline,
  // CLI-generated meta lines hidden, etc). Optional so wire-format
  // entries don't need to carry them.
  isCompactSummary?: boolean
  isMeta?: boolean
  compactMetadata?: CompactMetadata
  interruptedByUser?: boolean
  /** Native producer of a Bridge-retained entry, independent of its public
   * conversation/session ID. Never send it back to that native session. */
  bridgeNativeOrigin?: { engine: string; nativeId: string }
  /** Text recovered from streaming; keyed by the original message.id. */
  bridgeRecovery?: {
    shownText: string
    origin?: { messageId: string; sourceUuid: string; start: number; end: number }
  }
  bridgeRecoveryMatched?: number
  skippedByUser?: boolean
  attachment?: EntryAttachment
  /** Tool-burst pseudo-entry: collapses N consecutive tool_use turns into
   *  one card. Renderer fills this when grouping. */
  _groupEntries?: JsonlEntry[]

  // Some legacy system entries put plain text in `content` instead of
  // `message.content` — keep the field typed at the entry level so the
  // viewer can read it without `as any`.
  content?: string
}

export type { HistoryPartial, JsonlStatus } from './transcript-status.js'
