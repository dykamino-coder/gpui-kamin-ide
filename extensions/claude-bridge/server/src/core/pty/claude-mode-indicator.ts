// The permission mode Claude Code 2.1.336 names in the service area under its
// editor: "⏸ manual mode on · ? for shortcuts", "⏵⏵ accept edits on (shift+tab
// to cycle) · ← for agents" (its mode table: indicator + " on"). The hints
// after it depend on the width: a narrow console drops "? for shortcuts", and
// Manual then shows only "⏸ manual mode on" (recorded live, 62 columns). The
// indicator itself is the native control; the hints are not needed to read it.
const INDICATORS: Readonly<Record<string, string>> = {
  'manual mode': 'default',
  'accept edits': 'acceptEdits',
  'plan mode': 'plan',
  'bypass permissions': 'bypassPermissions',
  'auto mode': 'auto',
  "don't ask": 'dontAsk',
}
const INDICATOR = /^\s*(?:⏸|⏵⏵)\s+(manual mode|accept edits|plan mode|bypass permissions|auto mode|don't ask) on\b/

/** The mode a service-area line names, if it is the CLI's mode indicator. */
export function claudeModeIndicator(line: string): string | undefined {
  const match = INDICATOR.exec(line)
  return match ? INDICATORS[match[1]!] : undefined
}

/** The mode in the service area below the editor's lower rule; nothing above
 *  it (conversation text can quote any footer). */
export function claudeScreenMode(lines: readonly string[]): string | undefined {
  let rule = lines.length - 1
  while (rule >= 0 && !/^\s*─{4,}\s*$/.test(lines[rule]!)) rule--
  if (rule < 0) return undefined
  for (const line of lines.slice(rule + 1)) {
    const mode = claudeModeIndicator(line)
    if (mode) return mode
  }
  return undefined
}
