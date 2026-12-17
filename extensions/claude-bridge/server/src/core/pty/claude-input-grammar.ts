import type { TerminalInputGrammar } from './terminal-input-screen'
import { lastRow, nonemptyLine } from './line-index'
import { claudeModeIndicator } from './claude-mode-indicator'

const panelRule = (line: string) => /^\s*▔{4,}\s*$/.test(line)

/** Claude's picker has its own upper rule (▔), unlike the
 * bordered editor (─). The text of the selected message is opaque. */
export const claudeInputGrammar: TerminalInputGrammar = {
  prompt: /^\s*❯[\s\u00a0]?/,
  // Small terminal viewports can end inside the wrapped editor. Its upper
  // boundary and the entire visible editor must still be freshly painted.
  clippedComposer: true,
  // Claude's renderer rewrites only the cells that change: typing or erasing
  // repaints the edited rows of the editor and leaves its frame as it was.
  editsInPlace: true,
  // A named chat draws its name into the editor's upper rule.
  titledRule: true,
  panel(lines) {
    const bottom = lastRow(lines, nonemptyLine)
    if (bottom < 0 || !/^\s*Enter to continue · Esc to cancel\s*$/.test(lines[bottom]!)) return
    const top = lastRow(lines, panelRule, bottom)
    if (top >= 0) return { top, bottom }
  },
  footer(lines) {
    const footer = lines.filter((line) => line.trim())
    if (!footer.length) return 'composer'
    // These are native controls below the editor, never conversation text.
    // The mode indicator is one of them even when the width left no hint
    // beside it ("⏸ manual mode on" alone in a narrow console).
    return footer.every(
      (line) =>
        /(?:\? for shortcuts|shift\+tab\s+to\s+\S+|esc to interrupt)/i.test(line) || !!claudeModeIndicator(line),
    )
      ? footer.some((line) => /esc to interrupt/i.test(line))
        ? 'busy'
        : 'composer'
      : undefined
  },
}
