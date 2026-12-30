import type { TerminalCursor } from './terminal-frame'
import { lastAntigravityModels } from './antigravity-catalog'
import { parseInputRegions, type TerminalInputGrammar } from './terminal-input-screen'
import { lastRow, nonemptyLine, nonemptyRows } from './line-index'

const selectedLine = (line: string) => /^\s*>\s+\S/.test(line)
const blankLine = (line: string) => !line.trim()

/** Match the complete native model suffix, using the CLI's own catalog. A
 * prefix left by a redraw (including a partial busy hint) is never a model. */
function modelFooter(value: string): boolean {
  const plain = value
    .trim()
    .replace(/^(?:\? for shortcuts|esc to cancel)\s*/, '')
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

/** A finished agy frame: its prompt footer shows the permission mode. */
export function antigravityModeFrame(lines: readonly string[], cursor?: TerminalCursor): boolean {
  return antigravityPromptFrame(lines, cursor) && !!antigravityPermissionMode(lines)
}

/** Only the footer of the bottom bordered composer belongs to input readiness.
 * Conversation text above it may contain arbitrary picker titles and hints. */
export function antigravityPromptFooter(
  lines: readonly string[],
  cursor?: TerminalCursor,
): readonly string[] | undefined {
  const regions = parseInputRegions(lines, antigravityInputGrammar, cursor)
  return regions?.kind === 'composer' ? nonemptyRows(lines, regions.bottom).map((row) => lines[row]!) : undefined
}

const navigationFooter = /^\s*(?:Keyboard:\s*)?↑\/?↓\s+Navigate\b.*\benter\s+Select\b/i
const inlineChoiceOption = /\[[0-9A-Za-z]{1,4}\]\s+\S+/g
const surveySkipOption = /\[\s*0\s*\]\s+Skip\b/i

/** A selected row and a native navigation control form a panel in either
 * terminal buffer. Labels are user data; a clipped panel uses its item range
 * instead of the keyboard footer. Below the control row agy may keep one
 * status line: the busy hint, or the mode and model footer (a picker opened
 * under the composer, live 10.12), with blank lines between. */
function navigationPanel(lines: readonly string[]): { top: number; bottom: number } | undefined {
  const end = lastRow(lines, nonemptyLine)
  const above = lastRow(lines, nonemptyLine, end)
  const status = end >= 0 && (/^\s*esc to cancel\s*$/i.test(lines[end]!) || modelFooter(lines[end]!))
  for (const bottom of status ? [end, above] : [end]) {
    if (bottom < 0) continue
    if (!navigationFooter.test(lines[bottom]!) && !/^\s*\[\d+-\d+ of \d+ items\]\s*$/.test(lines[bottom]!)) continue
    const top = lastRow(lines, selectedLine, bottom)
    if (top >= 0) return { top, bottom: end }
  }
}

/** agy's own key-control row at the bottom of a panel that has no selected
 *  row: /mcp shows "Keyboard: esc Exit" under its server list, a scrolled view
 *  "↑/↓ Scroll … esc Close" (live 02.12, engines.ts). Like the selection
 *  panels, the row names the Escape that closes it ("esc Exit", "esc Close");
 *  the busy hint ("esc to cancel") names no such key and stays a turn.
 *  A picker's row ("enter Select … esc Cancel") is the selection rule's: a
 *  picker is a panel only with its selected row, so one a navigation drives
 *  (rewind, resume, model) while its list is still painting stays the
 *  navigation's, never a screen the chat offers to close. */
const keyControlRow = /^\s*(?:Keyboard:|↑\/?↓)\s.*\besc\s+(?:Exit|Close)\s*$/i

function keyControlPanel(lines: readonly string[]): { top: number; bottom: number } | undefined {
  const bottom = lastRow(lines, nonemptyLine)
  if (bottom < 0 || !keyControlRow.test(lines[bottom]!) || /\benter\s+Select\b/i.test(lines[bottom]!)) return undefined
  const top = lastRow(lines, blankLine, bottom) + 1
  return { top, bottom }
}

/** Inline single-key choice dialogs (e.g. CLI experience survey:
 *  `How's the CLI experience so far? [1] Good [2] Fine [3] Bad [0] Skip`)
 *  own terminal input until answered, even without a bordered composer or
 *  arrow-key navigation footer. */
function inlineChoicePanel(lines: readonly string[]): { top: number; bottom: number } | undefined {
  const end = lastRow(lines, nonemptyLine)
  if (end < 0) return undefined
  const bottomLine = lines[end]!
  const matches = bottomLine.match(inlineChoiceOption)
  if (!matches || matches.length < 2) return undefined
  let top = end
  if (end > 0 && lines[end - 1]!.trim() && !/^\s*─{4,}\s*$/.test(lines[end - 1]!)) {
    top = end - 1
  }
  return { top, bottom: end }
}

/** Default Skip key (`0`) for non-blocking Antigravity CLI feedback surveys. */
export function antigravitySurveyDismissKey(lines: readonly string[]): string | undefined {
  const panel = inlineChoicePanel(lines)
  if (!panel) return undefined
  return surveySkipOption.test(lines[panel.bottom]!) ? '0' : undefined
}

export const antigravityInputGrammar: TerminalInputGrammar = {
  prompt: /^\s*>\s?/,
  footer(lines) {
    const nonempty = lines.filter((line) => line.trim())
    // Under a bordered composer even the control row alone takes the keys.
    // With no composer a navigation can still be drawing its own list.
    if (antigravityPanel(lines) || nonempty.some((line) => navigationFooter.test(line) || keyControlRow.test(line)))
      return 'panel'
    if (nonempty.length !== 1) return undefined
    if (/^\s*esc to cancel/.test(nonempty[0]!) && modelFooter(nonempty[0]!)) return 'busy'
    return modelFooter(nonempty[0]!) ? 'composer' : undefined
  },
  panel: (lines) => antigravityPanel(lines),
  completion(lines) {
    const picker = navigationPanel(lines)
    return picker && /^\s*>\s+(\/[\w:-]+)(?:\s|$)/.exec(lines[picker.top]!)?.[1]
  },
}

function antigravityPanel(lines: readonly string[]): { top: number; bottom: number } | undefined {
  return navigationPanel(lines) ?? keyControlPanel(lines) ?? inlineChoicePanel(lines)
}

export function antigravityPermissionMode(lines: readonly string[]): string | undefined {
  const bottom = lines[lastRow(lines, nonemptyLine)]
  const footer = bottom && /^\s*(?:\? for shortcuts|esc to cancel)\s*(.*\S)\s*$/.exec(bottom)?.[1]
  const match = footer && /^(accept-edits|auto|plan)\s*·\s*\S/.exec(footer)
  if (match) return match[1] === 'accept-edits' ? 'acceptEdits' : match[1]
  // The ordinary mode has no label. Require the complete model/effort suffix
  // observed in the native footer rather than treating a partial label as default.
  if (footer && modelFooter(footer)) return 'default'
}
