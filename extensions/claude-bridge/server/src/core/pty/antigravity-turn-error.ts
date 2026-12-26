// What a chat shows when an Antigravity turn fails. agy wraps the provider's
// status into its own error and then appends the status again:
//   "generating and executing: transport error (ResourceExhausted, HTTP 429):
//    Individual quota reached. … Resets in 58h29m20s.: RESOURCE_EXHAUSTED
//    (code 429): Individual quota reached. … Resets in 58h29m20s."
// The chat card said every sentence twice. The appended status is dropped when
// the text before it already says it; the error log keeps the raw text.

const APPENDED_STATUS = /^([\s\S]*?): ([A-Z][A-Z_]+) \(code \d+\): ([\s\S]+)$/

export function antigravityTurnError(raw: string): string {
  const match = APPENDED_STATUS.exec(raw)
  if (!match) return raw
  const [, wrapped, , status] = match
  return wrapped!.includes(status!.trim()) ? wrapped!.trim() : raw
}
