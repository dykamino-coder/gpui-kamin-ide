import headless from '@xterm/headless'
import { terminalFrame } from './terminal-frame'

export interface TerminalInputGrammar {
  prompt: RegExp
  footer: (lines: readonly string[]) => 'composer' | 'busy' | 'panel' | undefined
  panel?: (lines: readonly string[]) => { top: number; bottom: number } | undefined
  clippedComposer?: boolean
}

export interface InputSurface {
  kind: 'unknown' | 'composer' | 'busy' | 'panel'
  revision: number
  panel: number
  returned: number
  draft?: string
}

/** History and the bordered editor are data. Only the region below the editor
 * may describe its owner. Cursor placement is not an ownership signal. */
export function parseInputRegions(lines: readonly string[], grammar: TerminalInputGrammar) {
  const border = (line: string) => /^\s*─{4,}\s*$/.test(line)
  for (let row = lines.length - 1; row > 0; row--) {
    if (!grammar.prompt.test(lines[row]!) || !border(lines[row - 1]!)) continue
    let bottom = lines.findIndex((line, i) => i > row && border(line))
    const clipped = bottom < 0
    if (clipped && !grammar.clippedComposer) continue
    if (clipped) bottom = lines.length - 1
    const footer = lines.slice(bottom + 1)
    const kind = grammar.footer(footer)
    if (!kind) break
    return {
      kind,
      top: row - 1,
      bottom,
      footerRows: footer.flatMap((line, i) => (line.trim() ? [bottom + 1 + i] : [])),
      draft: lines
        .slice(row, clipped ? bottom + 1 : bottom)
        .join('\n')
        .replace(grammar.prompt, '')
        .trim(),
    }
  }
  const panel = grammar.panel?.(lines)
  if (panel) return { ...panel, kind: 'panel' as const, footerRows: [panel.bottom], draft: '' }
  return undefined
}

/** One retained screen and one ownership automaton per process. Unknown or
 * partial frames cannot close a panel. A return needs a freshly painted frame,
 * not an old border/model suffix surviving underneath a redraw. */
export class TerminalInputScreen {
  private terminal = new headless.Terminal({ cols: 120, rows: 80, scrollback: 0, allowProposedApi: true })
  private facts: InputSurface = { kind: 'unknown', revision: 0, panel: 0, returned: 0 }
  private listeners = new Set<(facts: InputSurface) => void>()
  private painted = new Set<number>()
  private erased = new Set<number>()
  private previous: readonly string[] = []
  private outputRevision = 0
  private editorSeen = false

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
        return false
      })
    }
    this.terminal.buffer.onBufferChange(() => {
      this.painted.clear()
      this.erased.clear()
      this.previous = terminalFrame(this.terminal).lines
      // Fullscreen editors and panels can both use either buffer. A buffer
      // switch invalidates paint provenance; only rendered regions own input.
      this.editorSeen = false
    })
  }

  get current(): InputSurface {
    return this.facts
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
    const regions = parseInputRegions(terminalFrame(this.terminal).lines, this.grammar)
    if (!regions) {
      if (this.facts.kind !== 'panel') this.publish({ ...this.facts, kind: 'unknown' })
      return
    }
    const complete = [regions.top, regions.bottom, ...regions.footerRows].every((row) => this.painted.has(row))
    // After a panel, all editor boundaries must be repainted. While the editor
    // already owns input, an incremental footer repaint is a fresh observation.
    const fresh = complete || (this.editorSeen && regions.footerRows.some((row) => this.painted.has(row)))
    if (regions.kind === 'composer' && !fresh) return
    const wasPanel = this.facts.kind === 'panel'
    const panel = regions.kind === 'panel' && !wasPanel ? this.facts.panel + 1 : this.facts.panel
    if (regions.kind === 'panel') this.editorSeen = false
    else if (complete) this.editorSeen = true
    this.publish({
      kind: regions.kind,
      revision: this.outputRevision,
      panel,
      returned: this.facts.returned + (regions.kind === 'composer' && wasPanel ? 1 : 0),
      draft: regions.draft,
    })
    // A new owner must prove its own return. Retained rows from before it do
    // not count, including rows with identical text repainted using EL/ED.
    this.painted.clear()
  }

  dispose(): void {
    this.listeners.clear()
    this.terminal.dispose()
  }
}
