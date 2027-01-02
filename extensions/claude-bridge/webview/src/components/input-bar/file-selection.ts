//! Одна сводка для строки файла, подсказки и отправки. Разделители не входят в выделение.
import type { FilePanelSelection } from '@kamin/bridge-contracts/file-panel-state'

/** The host's mark at the end of a text longer than it passes on. */
const CUT = '\n… [truncated]'

export function describeSelection(sel: FilePanelSelection) {
  const { startLine, endLine, ranges } = sel
  const span = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`
  const height = endLine - startLine + 1
  if (!ranges?.length) {
    const truncated = sel.text.endsWith(CUT)
    return { label: span, lines: height, chars: sel.text.length - (truncated ? CUT.length : 0), truncated }
  }

  let lines = 0, chars = 0, last = 0
  for (const [line, , end, until, length] of ranges) {
    const bottom = end > line && until === 1 ? end - 1 : end
    lines += Math.max(0, bottom - Math.max(last, line - 1))
    last = Math.max(last, bottom)
    chars += length
  }
  const label = !chars ? `${ranges.length} carets` :
    lines === height && ranges.length <= lines ? span : `${ranges.length} ranges`
  return { label, lines, chars, truncated: chars + ranges.length - 1 > 40_000 }
}

export function editorContext(sel: FilePanelSelection): string {
  const { path: openedFile, startLine, endLine, ranges } = sel
  if (!ranges?.length) {
    return JSON.stringify({
      openedFile,
      selectedRange: startLine === endLine ? { line: startLine } : { startLine, endLine },
      textInSelectedRange: sel.text || null,
    }, null, 2)
  }
  const { label, chars, truncated } = describeSelection(sel)
  return JSON.stringify({
    openedFile,
    selectionLabel: label,
    selectedChars: chars,
    rangeFormat: '[line, column, endLine, endColumn, length] (1-based, exclusive end, UTF-16). Text joins ranges with LF. Zero length means a caret.',
    selectedRanges: ranges,
    textInSelectedRange: chars ? sel.text : null,
    ...(truncated && { truncated: true }),
  })
}
