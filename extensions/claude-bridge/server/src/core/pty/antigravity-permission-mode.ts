/** agy 1.5.20 renders the active mode in the prompt footer, on the shortcuts
 * line. A mode mentioned in history or a transition banner is not a report. */
export function antigravityPermissionMode(lines: readonly string[]): string | undefined {
  const bottom = [...lines].reverse().find((line) => line.trim())
  const match = bottom && /^\s*\? for shortcuts\s+(accept-edits|auto|plan)\s*·\s*\S/.exec(bottom)
  if (match) return match[1] === 'accept-edits' ? 'acceptEdits' : match[1]
}
