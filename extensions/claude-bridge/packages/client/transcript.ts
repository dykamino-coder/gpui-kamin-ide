// @kamin/bridge-client/transcript — the transcript wire model: the records a
// server writes for a conversation, the blocks of their messages, and the
// pure rule that grows a streaming message by a delta. A public entry of its
// own, covered by CLIENT_API_VERSION like the root entry: a renderer or a
// program that reads transcripts imports the model from here, and so does
// @kamin/bridge-contracts (its jsonl-types and streaming-delta re-export this
// entry), so no consumer reaches into the package's internal paths.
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
} from './session/transcript-model.js'
export { appendStreamingText, STREAM_STUB_TTL_MS, type StreamingTextDelta } from './session/streaming-delta.js'
