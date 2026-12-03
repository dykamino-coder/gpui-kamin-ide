/** agy 1.5.20 renders the active mode in the bottom prompt footer. During
 * tools it replaces the shortcuts hint with "esc to cancel". */
export function antigravityPromptFrame(lines: readonly string[]): boolean {
  for (let n = lines.length - 2; n >= 1; n--) {
    if (/^\s*>/.test(lines[n]!) && /^\s*─{4,}\s*$/.test(lines[n - 1]!)) {
      const bottom = lines.findIndex((line, i) => i > n && /^\s*─{4,}\s*$/.test(line))
      if (bottom > n && lines.slice(bottom + 1).some((line) => /\S/.test(line))) return true
    }
  }
  return false
}

export function antigravityPermissionMode(lines: readonly string[]): string | undefined {
  const bottom = [...lines].reverse().find((line) => line.trim())
  const footer = bottom && /^\s*(?:\? for shortcuts|esc to cancel)\s*(.*\S)\s*$/.exec(bottom)?.[1]
  const match = footer && /^(accept-edits|auto|plan)\s*·\s*\S/.exec(footer)
  if (match) return match[1] === 'accept-edits' ? 'acceptEdits' : match[1]
  // The ordinary mode has no label. Require the complete model/effort suffix
  // observed in the native footer rather than treating a partial label as default.
  if (footer && /^\S.+\s·\s(?:minimal|low|medium|high|max)\s*$/.test(footer)) return 'default'
}
