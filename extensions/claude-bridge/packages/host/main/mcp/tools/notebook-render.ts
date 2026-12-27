import { READ_LINE_LIMIT } from '@kamin/bridge-contracts/file-tool-contract'
import { stripVTControlCharacters } from 'node:util'
import type { McpResult } from '../tool-result'
import { formatKb } from './read-format'

export interface NotebookCell {
  cell_type: string
  source: string | string[]
  metadata?: Record<string, unknown>
  outputs?: unknown[]
  execution_count?: number | null
  id?: string
}

export interface Notebook {
  nbformat: number
  nbformat_minor: number
  metadata: Record<string, unknown>
  cells: NotebookCell[]
}

type Blocks = McpResult['content']

/** Notebooks keep text as one string or as an array of its lines. */
const joined = (value: unknown): string =>
  Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : ''

/** The first picture of an output that a model can look at. */
function picture(data: Record<string, unknown> | undefined): Blocks[number] | undefined {
  for (const mimeType of ['image/png', 'image/jpeg', 'image/gif', 'image/webp']) {
    const base64 = joined(data?.[mimeType]).replace(/\s/g, '')
    if (base64) return { type: 'image', data: base64, mimeType }
  }
}

function outputParts(output: Record<string, unknown>): Blocks {
  const text = (label: string, body: string): Blocks => [{ type: 'text', text: `${label}\n${body}` }]
  if (output.output_type === 'stream') return text(`[Output: ${String(output.name || 'stdout')}]`, joined(output.text))
  if (output.output_type === 'error') {
    const trace = Array.isArray(output.traceback) ? '\n' + stripVTControlCharacters(output.traceback.join('\n')) : ''
    return [{ type: 'text', text: `[Error: ${String(output.ename)}] ${String(output.evalue)}${trace}` }]
  }
  if (output.output_type !== 'execute_result' && output.output_type !== 'display_data') return []
  const data = output.data as Record<string, unknown> | undefined
  const plain = joined(data?.['text/plain'])
  const image = picture(data)
  return [...(plain ? text('[Output]', plain) : []), ...(image ? [image] : [])]
}

type Part = Blocks[number]
type Rendered = {
  header: string
  cells: { title: string; source: string; outputs: Blocks }[]
}

export function renderNotebook(notebookPath: string, notebook: Notebook): Rendered {
  return {
    header: `Notebook: ${notebookPath}\nFormat: ${notebook.nbformat}.${notebook.nbformat_minor}\nCells: ${notebook.cells.length}\n`,
    cells: notebook.cells.map((cell, i) => {
      const count = cell.execution_count != null ? ` [${cell.execution_count}]` : ''
      const id = cell.id ? ' id=' + cell.id : ''
      const outputs = cell.cell_type === 'code' && Array.isArray(cell.outputs) ? cell.outputs : []
      return {
        title: `--- Cell ${i} (${cell.cell_type})${count}${id} ---`,
        source: joined(cell.source),
        outputs: outputs.flatMap((output) => outputParts(output as Record<string, unknown>)),
      }
    }),
  }
}

// A row is a source or output line, one image or one fragment of a
// long line. Cell titles repeat on continuation and never consume offsets.
function* rows(text: string): Generator<string> {
  if (!text) yield ''
  for (let i = 0; i < text.length;) {
    const newline = text.indexOf('\n', i)
    const stop = newline < 0 ? text.length : newline
    do {
      let end = Math.min(stop, i + 4096)
      if (end < stop && /[\uD800-\uDBFF]/.test(text[end - 1]!)) end--
      yield text.slice(i, end)
      i = end
    } while (i < stop)
    i++
  }
}

function* cellRows(cell: Rendered['cells'][number]): Generator<string | Part> {
  yield* rows(cell.source)
  for (const output of cell.outputs) {
    if (output.type === 'text') yield* rows(output.text ?? '')
    else yield output
  }
}

export function notebookPage(view: Rendered, input: Record<string, unknown>, byteLimit?: number): Blocks {
  const first = Math.max(1, Number(input.offset) || 1)
  const limit = Number(input.limit) || READ_LINE_LIMIT
  // Reserve transport metadata and the next offset. Even escaped strings
  // stay below the independent text truncation ceiling on the server.
  const budget = (byteLimit ?? 4 * 1024 * 1024) - 512
  const header = Buffer.byteLength(JSON.stringify(view.header))
  let bytes = header
  let images = 0
  let lines = [view.header]
  const blocks: Blocks = []
  const flush = () => {
    if (lines.length) blocks.push({ type: 'text', text: lines.join('\n') })
    lines = []
  }
  let n = 0
  let more = false
  outer: for (const cell of view.cells) {
    const title = Buffer.byteLength(JSON.stringify(cell.title)) + 6
    let started = false
    for (const row of cellRows(cell)) {
      if (++n < first) continue
      const size = typeof row === 'string' ? 0 : Buffer.byteLength(JSON.stringify(row)) + 1
      // If the picture fits alone, start another page instead of dropping it.
      const omit = size > 0 && header + title + size + 128 > budget
      const pictureBytes = omit ? 0 : size
      const cost = (started ? 0 : title) + (typeof row === 'string' ? Buffer.byteLength(JSON.stringify(row)) + 2 : 128)
      const full = bytes + cost > 480000 || bytes + cost + images + pictureBytes > budget
      if (full && n === first) throw new RangeError('Notebook row exceeds the reply size limit.')
      if (n >= first + limit || full) {
        more = true
        break outer
      }
      bytes += cost
      images += pictureBytes
      if (!started) lines.push(cell.title)
      started = true
      if (typeof row === 'string') lines.push(row)
      else {
        flush()
        blocks.push(
          omit ? { type: 'text', text: `[Image omitted: ${formatKb(size)} does not fit in one answer]` } : row,
        )
      }
    }
    if (started) lines.push('')
  }
  if (more) lines.push(`[Partial notebook. Continue with Read offset=${n}.]`)
  else if (first > 1 && first > n) throw new RangeError(`End of notebook: ${n} rows. Use a smaller offset.`)
  flush()
  return blocks
}
