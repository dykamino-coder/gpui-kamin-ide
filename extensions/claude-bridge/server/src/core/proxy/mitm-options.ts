// What a session tells its proxy (native-mitm.ts) and hears from it.
import type { CompactionWindow } from './compaction-window'
import type { SynthAssistantEntry } from './entry-synthesizer'

export interface NativeMitmOptions {
  /** Diagnostics inspect redirects instead of following them. CLI default stays unchanged. */
  redirect?: 'manual' | 'follow'
  ptySessionId: string
  cliConversationId?: string
  upstreamProxyUrl?: string
  /** Session-level model the user picked (for side-quest detection by
   *  model-family comparison). */
  mainModel?: string
  /** What the CLI's module reports about its compactions; absent without it. */
  compaction?: () => CompactionWindow | undefined
  /** What is counted does not depend on whether side calls are shown, nor on the version of the UI protocol. */
  onUsage?: (entry: SynthAssistantEntry) => void
  /** The answer calls a tool; `rules`: what the context it came from has (rule-marks.ts). */
  onToolUse?: (id: string, rules: Set<string>, agent?: string) => void
  /** Bind the answer to this call before waiting for the body, pool or response. */
  onMessagesRequest?: () =>
    ((lastMessage: unknown) => Pick<NativeMitmOptions, 'onSnapshot' | 'onEntryUpdate'>) | undefined
  onEntryUpdate: (entry: SynthAssistantEntry, isSideQuest: boolean) => void
  /** Rate-limit / overload surfaced to the client so the chat can show
   *  "retrying in Ns" instead of stalling silently during CLI backoff. */
  onStatus?: (info: { code: number; retryAfterMs?: number }) => void
  /** New streaming protocol (client protocolVersion>=1): full entry ONLY at
   *  structural boundaries (message/block start-stop, finalize). */
  onSnapshot?: (entry: SynthAssistantEntry) => void
  /** New streaming protocol: incremental text/thinking append between the
   *  boundary snapshots. */
  onDelta?: (d: { msgId: string; blockIdx: number; appendText: string; kind: 'text' | 'thinking' }) => void
}
