import headless from '@xterm/headless'
import { terminalFrame } from './terminal-frame'
import type { TerminalCursor } from './terminal-frame'

export interface TerminalInputGrammar {
  prompt: RegExp
  footer: (lines: readonly string[]) => 'composer' | 'busy' | 'panel' | undefined
  panel?: (lines: readonly string[]) => { top: number; bottom: number } | undefined
  clippedComposer?: boolean
  /** The renderer edits the editor in place (only changed rows are written),
   *  so an edit inside a confirmed editor whose frame stays untouched shows its
   *  current draft. Renderers that redraw the editor over several frames do
   *  not declare it: a partial redraw is not a draft. */
  editsInPlace?: boolean
  /** The editor's upper rule may carry a title ("──── name ─"). */
  titledRule?: boolean
}

export interface InputSurface {
  kind: 'unknown' | 'composer' | 'busy' | 'panel'
  revision: number
  panel: number
  returned: number
  draft?: string
  complete?: boolean
}

/** Anchor at the bottom service area first. Neither history nor editor text
 * can terminate the editor by looking like a rule or a native control. The
 * cursor anchors its upper edge when it is inside the editor; some drivers
 * also leave the cursor in their service area. */
export function parseInputRegions(lines: readonly string[], grammar: TerminalInputGrammar, cursor?: TerminalCursor) {
  const border = (line: string) => /^\s*─{4,}\s*$/.test(line)
  let end = lines.length - 1
  while (end >= 0 && !lines[end]!.trim()) end--
  for (let bottom = end; bottom > 0; bottom--) {
    if (!border(lines[bottom]!)) continue
    const footer = lines.slice(bottom + 1)
    const kind = grammar.footer(footer)
    if (!kind) continue
    const lower = lines[bottom]!.trimEnd()
    const upper = (line: string) =>
      (border(line) && line.trimEnd() === lower) ||
      // The name the editor is titled with sits in its upper rule, which keeps
      // the lower rule's place and width.
      (!!grammar.titledRule &&
        /^\s*─{4,} \S.* ─+$/.test(line.trimEnd()) &&
        line.trimEnd().length === lower.length &&
        line.length - line.trimStart().length === lower.length - lower.trimStart().length)
    const candidates = lines.flatMap((line, row) =>
      row > 0 && row < bottom && grammar.prompt.test(line) && upper(lines[row - 1]!) ? [row] : [],
    )
    const anchored = cursor && cursor.row < bottom ? candidates.filter((row) => row <= cursor.row) : candidates
    const row = (anchored.length ? anchored : candidates).at(-1)
    if (row === undefined) continue
    return {
      kind,
      top: row - 1,
      bottom,
      footerRows: footer.flatMap((line, i) => (line.trim() ? [bottom + 1 + i] : [])),
      draft: lines.slice(row, bottom).join('\n').replace(grammar.prompt, '').trim(),
    }
  }
  const panel = grammar.panel?.(lines)
  if (panel) return { ...panel, kind: 'panel' as const, footerRows: [panel.bottom], draft: '' }
  // A clipped editor has no lower service area. Only a cursor inside its
  // visible body can anchor it; history alone cannot establish one.
  if (grammar.clippedComposer && cursor && end === lines.length - 1) {
    for (let row = Math.min(cursor.row, end); row > 0; row--) {
      if (!grammar.prompt.test(lines[row]!) || !border(lines[row - 1]!)) continue
      if (lines.slice(row + 1).some(border)) continue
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

/** One retained screen and one ownership automaton per process. Unknown or
 * partial frames cannot close a panel. A return needs a freshly painted frame,
 * not an old border/model suffix surviving underneath a redraw. */
/** How long a confirmed panel must stay off screen before it no longer owns input. */
const PANEL_GONE_SETTLE_MS = 150

export class TerminalInputScreen {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private facts: InputSurface = { kind: 'unknown', revision: 0, panel: 0, returned: 0 }
  private listeners = new Set<(facts: InputSurface) => void>()
  private painted = new Set<number>()
  private erased = new Set<number>()
  private previous: readonly string[] = []
  private outputRevision = 0
  private owner: InputSurface['kind'] = 'unknown'
  private confirmed: { top: number; bottom: number; footerRows: number[] } | undefined
  private synchronizing = false
  private panelGone: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly grammar: TerminalInputGrammar) {
    // Observe erasure without consuming the sequence: xterm still renders it.
    this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const cursor = terminalFrame(this.terminal).cursor.row
      const mode = params[0] ?? 0
      if (mode === 2 || mode === 3) this.observe()
      const start = mode === 0 ? cursor : 0
      const end = mode === 1 ? cursor + 1 : this.terminal.rows
      for (let row = start; row < end; row++) this.erased.add(row)
      return false
    })
    this.terminal.parser.registerCsiHandler({ final: 'K' }, () => {
      this.erased.add(terminalFrame(this.terminal).cursor.row)
      return false
    })
    for (const final of ['h', 'l']) {
      this.terminal.parser.registerCsiHandler({ prefix: '?', final }, (params) => {
        // Observe the rendered surface before it is replaced. A PTY packet
        // can contain both a complete panel and the returning editor. Buffer
        // selection supplies a render boundary, never ownership by itself.
        if (params.some((mode) => mode === 47 || mode === 1047 || mode === 1049)) this.observe()
        // Synchronized output (2026): rows written until it ends belong to one
        // frame still being painted.
        if (params.some((mode) => mode === 2026)) this.synchronizing = final === 'h'
        return false
      })
    }
    this.terminal.buffer.onBufferChange(() => {
      this.painted.clear()
      this.erased.clear()
      this.previous = terminalFrame(this.terminal).lines
      this.confirmed = undefined
      this.publish({ ...this.facts, complete: false })
      // Fullscreen editors and panels can both use either buffer. A buffer
      // switch invalidates paint provenance; only rendered regions own input.
    })
  }

  get current(): InputSurface {
    return this.facts
  }

  get lines(): readonly string[] {
    return this.previous
  }

  subscribe(listener: (facts: InputSurface) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  private publish(facts: InputSurface): void {
    this.facts = facts
    for (const listener of this.listeners) listener(facts)
  }

  resize(cols: number, rows: number): void {
    if (cols !== this.terminal.cols || rows !== this.terminal.rows) this.terminal.resize(cols, rows)
  }

  flush(callback: () => void): void {
    this.terminal.write('', callback)
  }

  output(data: string): void {
    this.terminal.write(data, () => this.observe())
  }

  private observe(): void {
    this.outputRevision++
    const { lines } = terminalFrame(this.terminal)
    lines.forEach((line, row) => {
      if (line !== this.previous[row] || this.erased.has(row)) this.painted.add(row)
    })
    this.erased.clear()
    this.previous = lines
    this.refresh()
  }

  refresh(): void {
    if (!this.painted.size) return
    const frame = terminalFrame(this.terminal)
    const regions = parseInputRegions(frame.lines, this.grammar, frame.cursor)
    const confirmed = this.confirmed
    if (
      regions &&
      confirmed &&
      regions.kind === this.facts.kind &&
      regions.top === confirmed.top &&
      regions.bottom === confirmed.bottom &&
      regions.footerRows.join() === confirmed.footerRows.join() &&
      [...this.painted].every((row) => row < regions.top || row > Math.max(regions.bottom, ...regions.footerRows))
    ) {
      // Conversation output outside the input region is not an input redraw.
      this.painted.clear()
      return
    }
    if (!regions) {
      // A panel owns input only while it is on screen: once every row it held
      // has been painted over in finished frames, it is gone even when what
      // replaced it is nothing this grammar knows. Holding the owner then kept
      // a chat's messages waiting for a picker nobody could see or close.
      // A frame between two paints of the same panel looks the same, so the
      // panel counts as gone only if it stays gone for a moment.
      if (this.owner === 'panel' && confirmed && !this.synchronizing && !this.panelGone) {
        let gone = true
        for (let row = confirmed.top; row <= confirmed.bottom && gone; row++) gone = this.painted.has(row)
        if (gone) this.panelGone = setTimeout(() => this.settlePanelGone(), PANEL_GONE_SETTLE_MS)
      }
      this.publish({ ...this.facts, kind: this.owner === 'panel' ? 'panel' : 'unknown', complete: false })
      return
    }
    this.cancelPanelGone()
    if (
      confirmed &&
      this.grammar.editsInPlace &&
      !this.synchronizing &&
      regions.kind === this.owner &&
      (regions.kind === 'composer' || regions.kind === 'busy') &&
      regions.top === confirmed.top &&
      regions.bottom === confirmed.bottom &&
      regions.footerRows.join() === confirmed.footerRows.join() &&
      !this.painted.has(regions.top) &&
      !this.painted.has(regions.bottom)
    ) {
      // An edit inside the editor the screen already confirmed: a renderer
      // that repaints only changed cells rewrites the edited rows alone and
      // leaves the editor's frame as confirmed. The draft is what the editor
      // shows now. A redraw of the frame itself (a clear, a resize) still has
      // to complete, and a panel's return still needs a fresh frame.
      this.publish({
        kind: regions.kind,
        revision: this.outputRevision,
        panel: this.facts.panel,
        returned: this.facts.returned,
        draft: regions.draft,
        complete: true,
      })
      this.painted.clear()
      return
    }
    const complete = Array.from(
      { length: Math.max(regions.bottom, ...regions.footerRows) - regions.top + 1 },
      (_, i) => regions.top + i,
    ).every((row) => this.painted.has(row))
    if (!complete) {
      this.publish({ ...this.facts, kind: this.owner === 'panel' ? 'panel' : 'unknown', complete: false })
      return
    }
    const wasPanel = this.owner === 'panel'
    const panel = regions.kind === 'panel' && !wasPanel ? this.facts.panel + 1 : this.facts.panel
    this.owner = regions.kind
    this.confirmed = regions
    this.publish({
      kind: regions.kind,
      revision: this.outputRevision,
      panel,
      returned: this.facts.returned + (regions.kind === 'composer' && wasPanel ? 1 : 0),
      draft: regions.draft,
      complete: true,
    })
    // A new owner must prove its own return. Retained rows from before it do
    // not count, including rows with identical text repainted using EL/ED.
    this.painted.clear()
  }

  private settlePanelGone(): void {
    this.panelGone = undefined
    if (this.owner !== 'panel' || this.synchronizing) return
    const frame = terminalFrame(this.terminal)
    if (parseInputRegions(frame.lines, this.grammar, frame.cursor)) return
    this.owner = 'unknown'
    this.confirmed = undefined
    this.publish({ ...this.facts, kind: 'unknown', complete: false })
  }

  private cancelPanelGone(): void {
    if (this.panelGone) clearTimeout(this.panelGone)
    this.panelGone = undefined
  }

  dispose(): void {
    this.cancelPanelGone()
    this.listeners.clear()
    this.terminal.dispose()
  }
}
