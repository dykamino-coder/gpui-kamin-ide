import type { TerminalCursor } from './terminal-frame'
import { lastAntigravityModels } from './antigravity-catalog'

/** Match the complete native model suffix, using the CLI's own catalog. A
 * prefix left by a redraw (including a partial busy hint) is never a model. */
function modelFooter(value: string): boolean {
  const plain = value
    .trim()
    .replace(/^(?:\? for shortcuts|esc to cancel)\s+/, '')
    .replace(/^(?:accept-edits|auto|plan)\s*·\s*/, '')
  return (lastAntigravityModels() ?? []).some((model) => {
    const variant = /^(.*)\s+\(([^()]*)\)$/.exec(model.name)
    if (!variant) return plain === model.name
    const level = model.id.slice(model.id.lastIndexOf('-') + 1)
    return plain === `${variant[1]} · ${level}`
  })
}

/** agy 1.5.20 renders the active mode in the bottom prompt footer. During
 * tools it replaces the shortcuts hint with "esc to cancel". */
export function antigravityPromptFrame(lines: readonly string[], cursor?: TerminalCursor): boolean {
  const footer = antigravityPromptFooter(lines, cursor)
  return !!footer && !footer.some((line) => /^\s*esc to cancel/.test(line))
}

/** Only the footer of the bottom bordered composer belongs to input readiness.
 * Conversation text above it may contain arbitrary picker titles and hints. */
export function antigravityPromptFooter(
  lines: readonly string[],
  cursor?: TerminalCursor,
): readonly string[] | undefined {
  for (let n = lines.length - 2; n >= 1; n--) {
    if (/^\s*>/.test(lines[n]!) && /^\s*─{4,}\s*$/.test(lines[n - 1]!)) {
      const bottom = lines.findIndex((line, i) => i > n && /^\s*─{4,}\s*$/.test(line))
      if (bottom <= n) continue
      // Native redraws can leave the cursor in the footer even while input is
      // available. The bordered composer and complete idle footer are the
      // readiness boundary; the cursor is not a reliable signal in this CLI.
      const footer = lines.slice(bottom + 1)
      const last = [...footer].reverse().find((line) => line.trim())
      // A retained model suffix does not complete a partially redrawn hint.
      // Native returns may omit the hint entirely, but never show its prefix.
      if (last && modelFooter(last)) return footer
    }
  }
  return undefined
}

export function antigravityPermissionMode(lines: readonly string[]): string | undefined {
  const bottom = [...lines].reverse().find((line) => line.trim())
  const footer = bottom && /^\s*(?:\? for shortcuts|esc to cancel)\s*(.*\S)\s*$/.exec(bottom)?.[1]
  const match = footer && /^(accept-edits|auto|plan)\s*·\s*\S/.exec(footer)
  if (match) return match[1] === 'accept-edits' ? 'acceptEdits' : match[1]
  // The ordinary mode has no label. Require the complete model/effort suffix
  // observed in the native footer rather than treating a partial label as default.
  if (footer && modelFooter(footer)) return 'default'
}
