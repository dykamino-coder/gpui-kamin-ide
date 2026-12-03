/** agy 1.5.20 renders the active mode in the prompt footer, on the shortcuts
 * line. A mode mentioned in history or a transition banner is not a report. */
export function antigravityPermissionMode(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const match = /^\s*\? for shortcuts\s+(accept-edits|auto|plan)\s*·/.exec(lines[i]!)
    if (match) return match[1] === 'accept-edits' ? 'acceptEdits' : match[1]
  }
}
