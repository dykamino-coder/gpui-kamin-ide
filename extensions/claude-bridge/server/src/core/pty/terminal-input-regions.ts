import type { TerminalCursor } from './terminal-frame'
import { borderLine, lastRow, nonemptyLine, nonemptyRows } from './line-index'

const prompts = new WeakMap<TerminalInputGrammar, (line: string) => boolean>()

/** How one CLI draws its input editor, panels and service footer. */
export interface TerminalInputGrammar {
  prompt: RegExp
  footer: (lines: readonly string[]) => 'composer' | 'busy' | 'panel' | undefined
  panel?: (lines: readonly string[]) => { top: number; bottom: number } | undefined
  /** The selected slash command below the editor, if the CLI shows one. */
  completion?: (footer: readonly string[]) => string | undefined
  clippedComposer?: boolean
  editsInPlace?: boolean // Only the edited rows repaint, without refreshing the frame.
  /** The editor's upper rule may carry a title ("──── name ─"). */
  titledRule?: boolean
}

/** Anchor at the bottom service area first. Neither history nor editor text
 * can terminate the editor by looking like a rule or a native control. The
 * cursor anchors its upper edge when it is inside the editor; some drivers
 * also leave the cursor in their service area. */
export function parseInputRegions(lines: readonly string[], grammar: TerminalInputGrammar, cursor?: TerminalCursor) {
  const border = borderLine
  let prompt = prompts.get(grammar)
  if (!prompt) {
    prompt = (line) => grammar.prompt.test(line)
    prompts.set(grammar, prompt)
  }
  const end = lastRow(lines, nonemptyLine)
  for (let bottom = lastRow(lines, border, end + 1); bottom > 0; bottom = lastRow(lines, border, bottom)) {
    const lower = lines[bottom]!.trimEnd()
    const upper = (line: string) =>
      (border(line) && line.trimEnd() === lower) ||
      // The name the editor is titled with sits in its upper rule, which keeps
      // the lower rule's place and width.
      (!!grammar.titledRule &&
        /^\s*─{4,} \S.* ─+$/.test(line.trimEnd()) &&
        line.trimEnd().length === lower.length &&
        line.length - line.trimStart().length === lower.length - lower.trimStart().length)
    const candidate = (before: number) => {
      for (let row = lastRow(lines, prompt, before); row > 0; row = lastRow(lines, prompt, row)) {
        if (upper(lines[row - 1]!)) return row
      }
      return undefined
    }
    const row = (cursor && cursor.row < bottom ? candidate(cursor.row + 1) : undefined) ?? candidate(bottom)
    if (row === undefined) continue
    const footerRows = nonemptyRows(lines, bottom)
    const kind = grammar.footer(footerRows.map((row) => lines[row]!))
    if (!kind) continue
    return {
      kind,
      top: row - 1,
      bottom,
      footerRows,
      draft: lines.slice(row, bottom).join('\n').replace(grammar.prompt, '').trim(),
    }
  }
  const panel = grammar.panel?.(lines)
  if (panel) return { ...panel, kind: 'panel' as const, footerRows: [panel.bottom], draft: '' }
  // A clipped editor has no lower service area. Only a cursor inside its
  // visible body can anchor it; history alone cannot establish one.
  if (grammar.clippedComposer && cursor && end === lines.length - 1) {
    for (let row = lastRow(lines, prompt, Math.min(cursor.row, end) + 1); row > 0; row = lastRow(lines, prompt, row)) {
      if (!border(lines[row - 1]!)) continue
      if (lastRow(lines, border) > row) continue
      return {
        kind: 'composer' as const,
        top: row - 1,
        bottom: end,
        footerRows: [],
        draft: lines
          .slice(row, end + 1)
          .join('\n')
          .replace(grammar.prompt, '')
          .trim(),
      }
    }
  }
  return undefined
}
