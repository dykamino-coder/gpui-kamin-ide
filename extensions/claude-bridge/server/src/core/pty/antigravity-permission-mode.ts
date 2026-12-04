import type { TerminalCursor } from './terminal-frame'
import { lastAntigravityModels } from './antigravity-catalog'
import { parseInputRegions, type TerminalInputGrammar } from './terminal-input-screen'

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
  const regions = parseInputRegions(lines, antigravityInputGrammar, cursor)
  return regions?.kind === 'composer' ? lines.slice(regions.bottom + 1) : undefined
}

const navigationFooter = /^\s*(?:Keyboard:\s*)?↑\/?↓\s+Navigate\b.*\benter\s+Select\b/i

/** A selected row and a native navigation control form a panel in either
 * terminal buffer. Labels are user data; a clipped panel uses its item range
 * instead of the keyboard footer. */
function navigationPanel(lines: readonly string[]): { top: number; bottom: number } | undefined {
  let end = lines.length - 1
  while (end >= 0 && !lines[end]!.trim()) end--
  for (let bottom = end; bottom >= Math.max(0, end - 1); bottom--) {
    if (bottom < end && !/^\s*esc to cancel\s*$/i.test(lines[end]!)) continue
    if (!navigationFooter.test(lines[bottom]!) && !/^\s*\[\d+-\d+ of \d+ items\]\s*$/.test(lines[bottom]!)) continue
    for (let top = bottom - 1; top >= 0; top--) {
      if (/^\s*>\s+\S/.test(lines[top]!)) return { top, bottom: end }
    }
  }
}

export const antigravityInputGrammar: TerminalInputGrammar = {
  prompt: /^\s*>\s?/,
  footer(lines) {
    const nonempty = lines.filter((line) => line.trim())
    if (navigationPanel(lines)) return 'panel'
    if (nonempty.length !== 1) return undefined
    if (/^\s*esc to cancel\b/.test(nonempty[0]!) && modelFooter(nonempty[0]!)) return 'busy'
    return modelFooter(nonempty[0]!) ? 'composer' : undefined
  },
  panel: navigationPanel,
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
