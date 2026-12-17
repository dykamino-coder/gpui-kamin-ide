import type { Stats } from 'node:fs'
import fsp, { type FileHandle } from 'node:fs/promises'
import { resolveToolPath } from '@kamin/bridge-host/main/utils/working-directory'
import type { ToolCallContext } from '../executor'
import { isUtf8 } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { readNotebookCached, sameRevision } from '@kamin/bridge-host/main/utils/file-read-cache'
import { withFileAccess } from '@kamin/bridge-host/main/mcp/tools/file-access'
import { readVersion } from '@kamin/bridge-host/bounded-file'
import { commitFileChange } from '@kamin/bridge-host/main/mcp/tools/file-mutation'
import { errorResult, textResult, type McpResult, MAX_READ_BYTES, isBlockedDevicePath } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { decodeText } from '@kamin/bridge-host/main/mcp/tools/text-codec'

async function notebookStat(file: string) {
  const stat = await fsp.stat(file)
  if (!stat.isFile()) throw new Error('Not a file: ' + file)
  if (stat.size > MAX_READ_BYTES) throw new Error('Notebook too large (50 MB cap)')
  return stat
}

async function parseNotebook(handle: FileHandle, stat: Stats, signal?: AbortSignal) {
  const raw = await readVersion(handle, stat.size, signal)
  if (!raw || !sameRevision(stat, await handle.stat())) throw new Error('Notebook changed during read. Retry.')
  signal?.throwIfAborted()
  if (!isUtf8(raw)) throw new Error('Invalid UTF-8 notebook')
  const { text, encoding } = decodeText(raw)
  const notebook: Notebook = JSON.parse(text)
  if (!Array.isArray(notebook?.cells)) throw new Error('Invalid notebook format: no cells array found')
  return { notebook, raw, encoding }
}

// Hold one descriptor through validation and commit so a path replacement
// cannot redirect a notebook edit to another file.
async function mutateNotebook(
  file: string, signal: AbortSignal | undefined, visit: (notebook: Notebook) => McpResult,
): Promise<McpResult> {
  const stat = await notebookStat(file)
  signal?.throwIfAborted()
  const handle = await fsp.open(file, 'r+')
  try {
    const { notebook, raw, encoding } = await parseNotebook(handle, stat, signal)
    const result = visit(notebook)
    if (result.isError) return result

    const serialized = JSON.stringify(notebook, null, 1) + '\n'
    const offset = encoding === 'utf8bom' ? 3 : 0
    const size = Buffer.byteLength(serialized) + offset
    if (size > MAX_READ_BYTES) return errorResult('Edited notebook exceeds 50 MB cap')
    // The input buffer is private. Reuse it if the new JSON fits, leaving the BOM in place.
    const bytes = size <= raw.length ? raw.subarray(offset, size) : Buffer.allocUnsafe(size - offset)
    if (bytes.write(serialized) !== bytes.length) throw new Error('Incomplete notebook encoding')
    await commitFileChange(file, handle, stat, { bytes, offset, size }, signal)
    return result
  } finally {
    await handle.close()
  }
}

function failure(err: unknown, file: string): McpResult {
  if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return errorResult('Notebook not found: ' + file)
  const msg = err instanceof Error ? err.message : String(err)
  return errorResult(err instanceof SyntaxError ? 'Failed to parse notebook JSON: ' + msg : msg)
}

interface NotebookCell {
  cell_type: string
  source: string | string[]
  metadata?: Record<string, unknown>
  outputs?: unknown[]
  execution_count?: number | null
  id?: string
}

interface Notebook {
  nbformat: number
  nbformat_minor: number
  metadata: Record<string, unknown>
  cells: NotebookCell[]
}

/**
 * NotebookRead — Read and render a Jupyter notebook's cells with outputs.
 */
export async function notebookRead(input: Record<string, unknown>, signal?: AbortSignal): Promise<McpResult> {
  const notebookPath = input.notebook_path as string || input.file_path as string
  if (!notebookPath) return errorResult('notebook_path is required')

  try {
    signal?.throwIfAborted()
    const stat = await notebookStat(notebookPath)
    signal?.throwIfAborted()
    const text = await readNotebookCached(notebookPath, stat, async () => {
      // Other callers may still need the same read after this caller cancels.
      const handle = await fsp.open(notebookPath, 'r')
      try {
        const { notebook } = await parseNotebook(handle, stat)
        return renderNotebook(notebookPath, notebook)
      } finally {
        await handle.close()
      }
    })
    signal?.throwIfAborted()
    return textResult(text)
  } catch (err) {
    return failure(err, notebookPath)
  }
}

function renderNotebook(notebookPath: string, notebook: Notebook): string {
  const lines: string[] = []
  lines.push(`Notebook: ${notebookPath}`)
  lines.push(`Format: ${notebook.nbformat}.${notebook.nbformat_minor}`)
  lines.push(`Cells: ${notebook.cells.length}`)
  lines.push('')

  for (let i = 0; i < notebook.cells.length; i++) {
    const cell = notebook.cells[i]!
    const source = Array.isArray(cell.source) ? cell.source.join('') : cell.source
    const execStr = cell.execution_count != null ? ` [${cell.execution_count}]` : ''

    const id = cell.id ? ' id=' + cell.id : ''
    lines.push(`--- Cell ${i} (${cell.cell_type})${execStr}${id} ---`)
    lines.push(source)

    // Render outputs for code cells
    if (cell.cell_type === 'code' && cell.outputs && Array.isArray(cell.outputs)) {
      for (const output of cell.outputs) {
        const out = output as Record<string, unknown>
        if (out.output_type === 'stream') {
          const text = Array.isArray(out.text) ? (out.text as string[]).join('') : out.text as string
          lines.push(`[Output: ${out.name || 'stdout'}]`)
          lines.push(text)
        } else if (out.output_type === 'execute_result' || out.output_type === 'display_data') {
          const data = out.data as Record<string, unknown> | undefined
          if (data?.['text/plain']) {
            const text = Array.isArray(data['text/plain']) ? (data['text/plain'] as string[]).join('') : data['text/plain'] as string
            lines.push('[Output]')
            lines.push(text)
          }
        } else if (out.output_type === 'error') {
          lines.push(`[Error: ${out.ename}] ${out.evalue}`)
        }
      }
    }

    lines.push('')
  }

  return lines.join('\n')
}

export async function notebookEdit(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  if (typeof input.notebook_path !== 'string' || !input.notebook_path) return errorResult('notebook_path is required')
  const file = resolveToolPath(input.notebook_path, context?.cwd)
  if (isBlockedDevicePath(file)) return errorResult('Refusing to edit blocking device path: ' + file)
  const { cell_id: id, cell_number: index, new_source: source, cell_type: type, edit_mode: mode = 'replace' } = input
  if (mode !== 'insert' && mode !== 'replace' && mode !== 'delete') return errorResult('Unknown edit_mode')
  if (type !== undefined && type !== 'code' && type !== 'markdown') return errorResult('Invalid cell_type')
  if (mode === 'insert' && !type) return errorResult('cell_type is required for insert mode')
  if (index !== undefined && (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0)) {
    return errorResult('cell_number must be a non-negative integer')
  }
  if (id !== undefined && (typeof id !== 'string' || !id)) return errorResult('Invalid cell_id')
  if (id === undefined && index === undefined && mode !== 'insert') return errorResult('cell_id or cell_number is required')

  const signal = context?.signal
  return withFileAccess(file, 'write', signal, () => mutateNotebook(file, signal, notebook => {
    const cells = notebook.cells
    let position = index ?? cells.length
    if (id !== undefined) {
      let found = -1
      for (let i = 0; i < cells.length; i++) {
        if (cells[i]!.id !== id) continue
        if (found >= 0) return errorResult('Ambiguous cell_id: ' + id)
        found = i
      }
      if (found < 0) return errorResult('Cell with id "' + id + '" not found in notebook')
      if (index !== undefined && index !== found) return errorResult('cell_id and cell_number disagree')
      position = found
    }
    if (position > cells.length || (position === cells.length && mode !== 'insert')) {
      return errorResult('cell_number ' + position + ' is out of range (notebook has ' + cells.length + ' cells)')
    }

    let message: string
    if (mode === 'delete') {
      const removed = cells.splice(position, 1)[0]!
      message = 'Deleted ' + removed.cell_type + ' cell at position ' + position + ' from ' + file
    } else {
      if (typeof source !== 'string') return errorResult('new_source is required for ' + mode + ' mode')
      const cell: NotebookCell = mode === 'insert' ? { cell_type: type!, source: [], metadata: {} } : cells[position]!
      cell.source = source.split('\n').map((line, i, lines) => i < lines.length - 1 ? line + '\n' : line)
      if (type) cell.cell_type = type
      if (cell.cell_type === 'code') {
        cell.outputs = []
        cell.execution_count = null
      } else {
        delete cell.outputs
        delete cell.execution_count
      }
      if (mode === 'insert') {
        if (notebook.nbformat === 4 && notebook.nbformat_minor >= 5) cell.id = randomUUID()
        cells.splice(position, 0, cell)
        message = 'Inserted ' + type + ' cell at position ' + position + ' in ' + file
      } else message = 'Replaced cell ' + position + ' in ' + file
    }

    return textResult(message)
  })).catch(err => failure(err, file))
}
