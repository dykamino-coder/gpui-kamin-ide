import type { ActivityWatch } from '../utils/file-activity'
import type { JsonlWatcher } from './jsonl-watcher'
import type { LiveSegmentIndex } from './live-segment-index'
import type { NewerTranscript } from './newer-transcript'
import type { SubagentJsonlWatcher } from './subagent-jsonl-watcher'
import type { TranscriptOutput } from './transcript-output'
import type { TranscriptSwitchReason } from './transcript-succession'
import type { WatchedTranscript } from './watched-transcript'

interface WatcherParts {
  at: WatchedTranscript
  output: { -readonly [K in keyof TranscriptOutput]: TranscriptOutput[K] }
  index: LiveSegmentIndex
  subagents: {
    watchers: Map<string, SubagentJsonlWatcher>
    retired: Map<string, unknown>
    scanFiles: () => Promise<void>
    selected: string | null
  }
  tail: { timer: ActivityWatch | null; start(): void; check(): Promise<void> }
  replay: { show(): void }
  succession: { newer: NewerTranscript; discovered(file: string): void }
  discovery: { find(): Promise<string | null> }
  open(file: string): void
  switchToFile(file: string, reason: TranscriptSwitchReason): void
}

/** The parts of a watcher, for tests that name its file or run one pass by hand. */
export function partsOf(watcher: JsonlWatcher): WatcherParts {
  return watcher as unknown as WatcherParts
}
