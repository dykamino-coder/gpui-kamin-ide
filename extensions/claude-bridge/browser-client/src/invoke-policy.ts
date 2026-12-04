// A workspace restores at most 500 tabs. Budget three overlapping per-tab
// operations (initial draft read, refresh, save), plus 548 UI/global requests.
// History snapshots are events and do not consume invoke slots.
export const MAX_PENDING_INVOKES = 2048
export const INVOKE_DEADLINE_MS = 300_000

// Human decisions end on an answer or document/connection retirement.
const HUMAN_DECISION_CHANNELS = new Set([
  'select-folder', 'open-file-dialog', 'open-image-dialog', 'save-text-as',
  'jsonl:download', 'jsonl:download-all', 'diag:save', 'plugins:install-local',
])
export function invokeDeadlineMs(channel: string): number | undefined {
  return HUMAN_DECISION_CHANNELS.has(channel) ? undefined : INVOKE_DEADLINE_MS
}
