// A workspace restores at most 500 tabs. Budget three overlapping per-tab
// operations (initial draft read, refresh, save), plus 548 UI/global requests.
// History snapshots are events and do not consume invoke slots.
export const MAX_PENDING_INVOKES = 2048
export const INVOKE_DEADLINE_MS = 300_000
