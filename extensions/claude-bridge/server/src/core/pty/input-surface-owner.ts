import type { TerminalCursor } from './terminal-frame'
import { parseInputRegions, type TerminalInputGrammar } from './terminal-input-regions'
import { registeredTimers } from '../utils/registered-timers'
import { moveRowProof } from './terminal-row-move'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.input-surface-owner')

export interface InputSurface {
  kind: 'unknown' | 'composer' | 'busy' | 'panel'
  revision: number
  panel: number
  returned: number
  draft?: string
  complete?: boolean
  shown?: string // The editor's text in an unproven frame: one that lost a row repaints only what changed.
}

const PANEL_GONE_SETTLE_MS = 150

export class InputSurfaceOwner {
  protected facts: InputSurface = { kind: 'unknown', revision: 0, panel: 0, returned: 0 }
  protected listeners = new Set<(facts: InputSurface) => void>()
  protected painted = new Set<number>()
  protected erased = new Set<number>()
  protected previous: string[] = []
  protected outputRevision = 0
  protected owner: InputSurface['kind'] = 'unknown'
  protected confirmed: { top: number; bottom: number; footerRows: number[] } | undefined
  protected synchronizing = false
  protected panelGone: ReturnType<typeof setTimeout> | undefined
  protected cursorAt: TerminalCursor = { row: 0, column: 0 }

  constructor(protected readonly grammar: TerminalInputGrammar) {}

  get current(): InputSurface {
    return this.facts
  }

  /** A paste can hide the footer. Inspect only the previously confirmed
   * single-line editor, without granting ownership to a partial frame. */
  get pasteRow(): string | undefined {
    const box = this.confirmed
    if (!box || this.synchronizing || this.owner === 'panel' || box.bottom !== box.top + 2) return
    const rule = this.previous[box.top]
    const row = this.previous[box.top + 1]
    if (!rule || !/^\s*─{4,}\s*$/.test(rule) || rule !== this.previous[box.bottom]) return
    if (row && this.grammar.prompt.test(row)) return row.replace(this.grammar.prompt, '').trim()
  }

  get lines(): readonly string[] {
    return this.previous
  }

  subscribe(listener: (facts: InputSurface) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  protected publish(facts: InputSurface): void {
    this.facts = facts
    for (const listener of this.listeners) listener(facts)
  }

  protected frame() {
    return { lines: this.previous, cursor: this.cursorAt }
  }

  protected moveRows(start: number, end: number, delta: number): void {
    for (const proof of [this.painted, this.erased]) moveRowProof(proof, start, end, delta)
    const box = this.confirmed
    if (!box || box.top > end || Math.max(box.bottom, ...box.footerRows) < start) return
    const last = Math.max(box.bottom, ...box.footerRows)
    if (
      this.facts.complete &&
      !this.synchronizing &&
      (this.owner === 'composer' || this.owner === 'busy') &&
      box.top >= start &&
      last <= end &&
      box.top + delta >= start &&
      last + delta <= end
    ) {
      this.confirmed = {
        top: box.top + delta,
        bottom: box.bottom + delta,
        footerRows: box.footerRows.map((row) => row + delta),
      }
    } else {
      this.confirmed = undefined
      this.unproven()
    }
  }

  private unproven(shown?: string): void {
    this.publish({ ...this.facts, kind: this.owner === 'panel' ? 'panel' : 'unknown', complete: false, shown })
  }

  refresh(frame?: { lines: readonly string[]; cursor: TerminalCursor }): void {
    if (!this.painted.size) return
    frame ??= this.frame()
    const confirmed = this.confirmed
    if (confirmed && [...this.painted].every((row) => row < confirmed.top)) {
      this.painted.clear()
      return
    }
    const regions = parseInputRegions(frame.lines, this.grammar, frame.cursor)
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
      this.unproven()
      return
    }
    this.cancelPanelGone()
    // A turn ends with its service area alone rewritten. After a frame drawn in
    // full during the turn (a resize) nothing else is ever painted again, and
    // the editor stayed "busy" until the next resize.
    const turnEnded =
      this.owner === 'busy' &&
      regions.kind === 'composer' &&
      regions.footerRows.length > 0 &&
      regions.footerRows.every((row) => this.painted.has(row))
    if (
      confirmed &&
      this.grammar.editsInPlace &&
      !this.synchronizing &&
      (regions.kind === this.owner || turnEnded) &&
      (regions.kind === 'composer' || regions.kind === 'busy') &&
      regions.top === confirmed.top &&
      regions.bottom === confirmed.bottom &&
      regions.footerRows.join() === confirmed.footerRows.join() &&
      !this.painted.has(regions.top) &&
      !this.painted.has(regions.bottom)
    ) {
      // Only an edit inside an unchanged, confirmed frame can update a draft.
      this.owner = regions.kind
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
    // Native CLIs replace only the status below an unchanged editor when a
    // turn starts. That proves a busy input target, never an idle return. An
    // incomplete editor/panel invalidates this proof until a full frame.
    const busyFooter =
      confirmed &&
      this.facts.complete === true &&
      !this.synchronizing &&
      (this.owner === 'composer' || this.owner === 'busy') &&
      regions.kind === 'busy' &&
      regions.top === confirmed.top &&
      regions.bottom === confirmed.bottom &&
      regions.footerRows.join() === confirmed.footerRows.join() &&
      regions.footerRows.every((row) => this.painted.has(row)) &&
      [...this.painted].every((row) => row < regions.top || row > regions.bottom)
    // A row-diff renderer (agy) writes only rows whose text changes. When a
    // tool row pushes its editor down by two rows, the old bottom rule is the
    // new top rule: the paint passes over it with a bare line feed. A row of
    // the frame still published as complete, untouched since and lying
    // between rows this paint wrote, keeps its proof for the same owner. A
    // row the paint has not reached yet (above or below all of them) does not.
    const keptLast = confirmed && Math.max(confirmed.bottom, ...confirmed.footerRows)
    const written = [...this.painted]
    const kept = (row: number) =>
      !!confirmed &&
      this.facts.complete === true &&
      !this.synchronizing &&
      (this.owner === 'composer' || this.owner === 'busy') &&
      regions.kind === this.owner &&
      row >= confirmed.top &&
      row <= keptLast! &&
      written.some((other) => other < row) &&
      written.some((other) => other > row)
    const complete =
      busyFooter ||
      // The editor and each line of the service area must be freshly painted.
      // A blank row beside those lines is no part of the proof: a renderer that
      // writes only changed cells skips it when the dialog it replaces was blank
      // there too, and the returned editor then stayed "unknown" for good.
      [
        ...Array.from({ length: regions.bottom - regions.top + 1 }, (_, i) => regions.top + i),
        ...regions.footerRows,
      ].every((row) => this.painted.has(row) || kept(row))
    if (!complete) {
      this.unproven(regions.kind === 'panel' ? undefined : regions.draft)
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
    const frame = this.frame()
    if (parseInputRegions(frame.lines, this.grammar, frame.cursor)) return
    this.owner = 'unknown'
    this.confirmed = undefined
    this.publish({ ...this.facts, kind: 'unknown', complete: false })
  }

  protected cancelPanelGone(): void {
    if (this.panelGone) clearTimeout(this.panelGone)
    this.panelGone = undefined
  }

  dispose(): void {
    this.cancelPanelGone()
    this.listeners.clear()
  }
}
