export const OUTPUT_DEBOUNCE_MS = 8
export const OUTPUT_MAX_WAIT_MS = 32
// Bound private batches even when onData fires faster than timers can run.
// 8K UTF-16 units also bound JSON escaping to <50KB per output frame.
export const OUTPUT_BATCH_MAX_CHARS = 8192

// CLI prints retry log lines like:
//   "ConnectionRefused · https://api.anthropic.com/v1/messages?beta=true · retry in 529ms (attempt 1/10)"
// We capture every match into the api_errors table for the dashboard
// errors badge + chart. Pattern is intentionally permissive on the
// error-type slug (CLI varies it: ConnectionRefused, Timeout, 429, etc.).
// A word is tried from its start only: tried from every letter, one long word
// (base64, a minified file) took seconds of the main thread.
export const API_ERROR_RE =
  /(?<![\w-])([\w-]+)\s*·\s*(https:\/\/api\.anthropic\.com\/[^\s·]+)\s*·\s*retry in (\d+)ms\s*\(attempt\s*(\d+)\/(\d+)\)/g
// Non-retryable fatal errors — CLI prints `API Error: <Type> fetching "<url>"`
// and aborts the turn without a retry-counter line. Without a separate match
// these never make it into api_errors and the dashboard shows 0.
export const API_ERROR_FATAL_RE = /API Error:\s*(\w+(?:Error)?)\s+fetching\s+"(https:\/\/api\.anthropic\.com\/[^"]+)"/g

// Dedupe nearby matches — CLI sometimes prints the same retry line
// twice as it redraws the status. Key on (errorType+url+attempt) and
// suppress duplicates within 2 seconds.
export const recentErrorKey = new Map<string, number>()
export const ERROR_DEDUPE_MS = 2000
// Server-side scrollback snapshot — replayed to clients on
// reconnect/reattach. Bumped from 200/50KB → 5000/500KB to match VSCode's
// `terminal.integrated.persistentSessionScrollback` default. Memory cost
// per active session is bounded; idle sessions get reaped after 30 min
// regardless. The line cap is hit far more often than the byte cap on
// chat-style streams (assistant text rarely exceeds ~80 chars/line).
export const OUTPUT_BUFFER_MAX_LINES = 5000
export const OUTPUT_BUFFER_MAX_BYTES = 500_000
// Eviction hysteresis: only trim once the buffer is this far past a cap, so the
// O(n) splice runs once per ~slack of output instead of on every chunk.
export const OUTPUT_BUFFER_SLACK_LINES = 512
export const OUTPUT_BUFFER_SLACK_BYTES = 131_072

// Status-line detection (see attachOutputDebounce). Module-level so they're
// compiled once, not per chunk. SPIN_SCAN (global) locates spinner glyphs in the
// RAW chunk so we ANSI-strip only a small window around the footer status line
// instead of the whole (~5KB full-repaint) chunk on every frame.
// Anchor scan uses only the DISTINCTIVE status glyphs (Braille spinner frames +
// ✳/✻) — NOT '·'/'*', which recur as content/separator chars (the status detail
// itself is "(58s · ↓ …)") and would make the localized scan degenerate to
// dozens of false windows per frame. The CLI status line always leads with one
// of these distinctive glyphs; STATUS_RE below still allows '·'/'*' in the match.
export const SPIN_SCAN = /[✳✻⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g
export const ANSI_STRIP_CSI = /\x1b\[[0-9;?]*[A-Za-z]/g
export const ANSI_STRIP_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
export const STATUS_RE = /[·*✳✻⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*([A-Za-zА-Яа-я][A-Za-zА-Яа-я ]{2,30}[…])\s*\(([^)]{2,80})\)/
export const OSC_TITLE_RE = /\x1b\](?:0|2);([^\x07\x1b]+)(?:\x07|\x1b\\)/
export const STATUS_WINDOW = 400 // bytes stripped around a spinner glyph (status ≤ ~120 rendered)
/** A CLI at work puts a mark before its window title (◐ ◑, Braille dots). At rest
 *  the mark is an emoji-like ✳, and a starting CLI shows the bare name. */
export const TITLE_AT_WORK_RE = /^(?!\p{Extended_Pictographic})\p{So}\s/u
