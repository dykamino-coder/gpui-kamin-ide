// How a transcript says that the person stopped the turn. Claude Code writes a
// user row of its own; ChatGPT and Antigravity get a system note from Bridge.

const CLAUDE = new Set(['[Request interrupted by user]', '[Request interrupted by user for tool use]'])
const NOTE = 'Interrupted by user'

interface Row {
  type?: unknown
  content?: unknown
  isSidechain?: unknown
  message?: unknown
}

function firstText(message: unknown): string {
  const content = (message as { content?: unknown } | undefined)?.content
  if (typeof content === 'string') return content.trim()
  const block = Array.isArray(content) ? content.find((one) => one?.type === 'text') : undefined
  return typeof block?.text === 'string' ? block.text.trim() : ''
}

/** Whether the newest turn in these rows was stopped by the person. A message
 *  or an answer after the stop belongs to the next turn. */
export function lastTurnStopped(rows: readonly object[]): boolean {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i] as Row
    if (row.isSidechain) continue
    if (row.type === 'system' && row.content === NOTE) return true
    if (row.type === 'user') return CLAUDE.has(firstText(row.message))
    if (row.type === 'assistant') return false
  }
  return false
}
