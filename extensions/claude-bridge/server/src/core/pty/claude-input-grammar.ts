import type { TerminalInputGrammar } from './terminal-input-screen'

/** Claude's normal-buffer picker has its own upper rule (▔), unlike the
 * bordered editor (─). The text of the selected message is opaque. */
export const claudeInputGrammar: TerminalInputGrammar = {
  prompt: /^\s*❯[\s\u00a0]?/,
  // Small terminal viewports can end inside the wrapped editor. Its upper
  // boundary and the entire visible editor must still be freshly painted.
  clippedComposer: true,
  panel(lines) {
    for (let top = lines.length - 1; top >= 0; top--) {
      if (!/^\s*▔{4,}\s*$/.test(lines[top]!)) continue
      const bottom = lines.findIndex((line, row) => row > top && /^\s*Enter to continue · Esc to cancel\s*$/.test(line))
      if (bottom >= 0) return { top, bottom }
    }
    return undefined
  },
  footer(lines) {
    const footer = lines.filter((line) => line.trim())
    if (!footer.length) return 'composer'
    // These are native controls below the editor, never conversation text.
    return footer.some((line) => /(?:\? for shortcuts|shift\+tab|esc to interrupt)/i.test(line))
      ? footer.some((line) => /esc to interrupt/i.test(line))
        ? 'busy'
        : 'composer'
      : undefined
  },
}
