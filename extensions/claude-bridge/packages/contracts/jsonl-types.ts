// The transcript model lives with the SDK that reads it, behind its public
// `@kamin/bridge-client/transcript` entry; contracts re-export it for the server and the views.
export type {
  AttachmentBlock,
  ContentBlock,
  ImageBlock,
  JsonlEntry,
  JsonlStatus,
  RedactedThinkingBlock,
  TextBlock,
  ThinkingBlock,
  ToolReferenceBlock,
  ToolResultBlock,
  ToolUseBlock,
} from '@kamin/bridge-client/transcript'

/** Live only. A reconnect stays current until progress or an explicit clear. */
export type StreamingStatus =
  | { code: number; retryAfterMs?: number | undefined }
  | { reconnect: { attempt?: number; limit?: number; warning?: { text: string; details: string } } | null }
