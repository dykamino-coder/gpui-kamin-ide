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
const joined = (value: unknown): string => Array.isArray(value) ? value.join('') : typeof value === 'string' ? value : ''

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

/** The cells in order: text up to a picture, the picture, the text after it. */
export function renderNotebook(notebookPath: string, notebook: Notebook): Blocks {
  const blocks: Blocks = []
  let lines = [
    `Notebook: ${notebookPath}`,
    `Format: ${notebook.nbformat}.${notebook.nbformat_minor}`,
    `Cells: ${notebook.cells.length}`,
    '',
  ]
  const flush = () => {
    if (lines.length) blocks.push({ type: 'text', text: lines.join('\n') })
    lines = []
  }
  notebook.cells.forEach((cell, i) => {
    const count = cell.execution_count != null ? ` [${cell.execution_count}]` : ''
    const id = cell.id ? ' id=' + cell.id : ''
    lines.push(`--- Cell ${i} (${cell.cell_type})${count}${id} ---`, joined(cell.source))
    const outputs = cell.cell_type === 'code' && Array.isArray(cell.outputs) ? cell.outputs : []
    for (const part of outputs.flatMap((output) => outputParts(output as Record<string, unknown>))) {
      if (part.type === 'text') { lines.push(part.text!); continue }
      flush()
      blocks.push(part)
    }
    lines.push('')
  })
  flush()
  return blocks
}

/** A picture that would push the answer over its limit is named, not sent:
 *  the text of the notebook stays readable. */
export function withinLimit(blocks: Blocks, limit = Infinity): Blocks {
  let room = limit - Buffer.byteLength(JSON.stringify(blocks.filter((block) => block.type === 'text')))
  return blocks.map((block) => {
    if (block.type === 'text') return block
    const size = JSON.stringify(block).length + 1
    if (size > room) return { type: 'text', text: `[Image omitted: ${formatKb(size)} does not fit in one answer]` }
    room -= size
    return block
  })
}
