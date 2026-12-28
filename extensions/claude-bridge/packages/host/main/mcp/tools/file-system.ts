import { GLOB_DISPLAY_LIMIT, READ_LINE_LIMIT, READ_LINES, rangeError } from '@kamin/bridge-contracts/file-tool-contract'
import type fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { notebookRead } from './notebook'
import { MAX_CACHEABLE_FILE_BYTES, readTextCached, rememberRange, streamTail } from '../../utils/file-read-cache'
import { formatKb, formatRead } from './read-format'
import { readImage } from './read-image'
import { viewed, viewedRange } from './file-versions'
import { lineWindow, readLineWindow } from './read-range'
import { invalidUnicode, pathError } from './file-input'
import { withFileAccess } from './file-access'
import { EDIT_SIZE_ERROR } from './edit-text'
import { createFile, editExistingFile, writeContents } from './file-mutation'
import { searchPathDisplay } from './search-paths'
import { newestPaths, visiblePaths } from './file-order'
import { globQuery, listGlob, MAX_GLOB_LISTED } from './glob-tool'
import { resolveToolPath, resolveWorkingDirectory } from '../../utils/working-directory'
import type { ToolCallContext } from '../executor'
import { userReadDenyFilter } from '../user-deny-rules'
import {
  type McpResult, textResult, errorResult, MAX_READ_BYTES, WARN_READ_BYTES, IMAGE_EXTENSIONS, isBlockedDevicePath,
} from './fs-shared'

export type { McpResult } from './fs-shared'
export { grepSearch } from './grep-tool'

// Only join callers queued before stat starts. A later Read must always see
// a fresh revision, even if an earlier stat is still in flight.
const queuedStats = new Map<string, Promise<fs.Stats>>()
function readStat(file: string): Promise<fs.Stats> {
  const existing = queuedStats.get(file)
  if (existing) return existing
  const stat = Promise.resolve().then(() => {
    queuedStats.delete(file)
    return fsp.stat(file)
  })
  queuedStats.set(file, stat)
  return stat
}

export async function readFile(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const problem = pathError(input.file_path, 'file_path')
  if (problem) return errorResult(problem)
  const filePath = resolveToolPath(input.file_path as string, context?.cwd)
  const invalid = rangeError(input, READ_LINES)
  if (invalid) return errorResult(invalid)
  if (input.byte_offset !== undefined || input.byte_limit !== undefined)
    return errorResult('byte_offset and byte_limit require a bridge-media:// attachment')
  if (isBlockedDevicePath(filePath)) return errorResult(`Refusing to read blocking device path: ${filePath}`)

  return withFileAccess(filePath, 'read', context?.signal, async () => {
    const ext = path.extname(filePath).toLowerCase()

    if (ext === '.pdf') {
      return errorResult(
        'PDF reading is not supported by this Read tool. Use the Bash tool with `pdftotext` or similar to extract PDF text.',
      )
    }

    if (ext === '.ipynb') {
      return notebookRead({ file_path: filePath, offset: input.offset, limit: input.limit }, context)
    }

    const stat = await readStat(filePath)
    if (!stat.isFile()) return errorResult(`Not a file: ${filePath}`)
    const image = IMAGE_EXTENSIONS.has(ext)
    const explicitLimit = input.limit as number | undefined
    if (stat.size > MAX_READ_BYTES && (image || !explicitLimit)) {
      return errorResult(
        'File too large (' + formatKb(stat.size) + '). ' + (image
          ? 'Image exceeds the ' + formatKb(MAX_READ_BYTES) + ' limit.'
          : 'Use a positive limit and offset within the first ' + formatKb(MAX_READ_BYTES) + ', or use Bash with head/tail/sed.'),
      )
    }

    if (image) return readImage(filePath, ext, stat, context)

    const ranged = input.offset !== undefined || input.limit !== undefined
    if (!ranged && stat.size > WARN_READ_BYTES) {
      return errorResult(
        // Native Read's wording, without its allow_large escape: this Read has
        // no such parameter, and the server's result limit would cut the file.
        `File content (${formatKb(stat.size)}) exceeds maximum allowed size (${formatKb(WARN_READ_BYTES)}). ` +
          `Use offset and limit parameters to read specific portions of the file, ` +
          `or search for specific content instead of reading the whole file.`,
      )
    }
    const offset = typeof input.offset === 'number' ? Math.max(0, input.offset - 1) : 0
    const limit = explicitLimit ?? READ_LINE_LIMIT
    // A range of a file too large for the read cache: read only up to it.
    const showTotal = input.limit === undefined
    if (ranged && stat.size > MAX_CACHEABLE_FILE_BYTES) {
      context?.signal?.throwIfAborted()
      const pageResult = async (page: ReturnType<typeof lineWindow>) => {
        const result = formatRead(page, offset, showTotal)
        if (page.lines.length && context?.fileOwner && !result.isError && stat.size <= MAX_READ_BYTES)
          await viewedRange(context, filePath, stat)
        return result
      }
      const tail = !showTotal && streamTail(filePath, stat)
      if (tail && offset >= tail.line) {
        const cached = lineWindow(tail.text, offset - tail.line, limit)
        // Only a terminating LF proves that the last requested line is complete.
        if (cached.more) return pageResult(cached)
      }
      const view = await readLineWindow(filePath, offset, limit, showTotal, context?.signal, stat)
      return view ? pageResult(view) : binaryReadError(filePath)
    }
    const file = await readTextCached(filePath, stat)
    context?.signal?.throwIfAborted()
    const hit = file.range
    if (hit && hit.offset === offset && hit.limit === limit && hit.showTotal === showTotal) {
      if (file.version) await viewed(context, filePath, file.version)
      return textResult(hit.text)
    }
    if (file.binary) return binaryReadError(filePath)
    const raw = file.content
    if (!offset && !raw.trim().length) {
      if (file.version) await viewed(context, filePath, file.version)
      return textResult('<system-reminder>Warning: File exists but has empty contents.</system-reminder>')
    }
    const page = lineWindow(file, offset, limit)
    const result = formatRead(page, offset, showTotal)
    if (page.lines.length && !result.isError && file.version) await viewed(context, filePath, file.version)
    const text = result.content[0]?.text
    if (page.lines.length && !result.isError && text) rememberRange(filePath, file, { offset, limit, showTotal, text })
    return result
  }).catch(err => fsError(err, filePath))
}

function binaryReadError(filePath: string): McpResult {
  return errorResult(
    `This tool cannot read binary files. ${filePath} appears to be binary (it contains NUL bytes). ` +
      `Use Bash (for example \`xxd | head\` or \`file\`) to inspect it.`,
  )
}

function fsError(err: unknown, filePath: string): McpResult {
  const code = (err as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') return errorResult(`File does not exist: ${filePath}`)
  if (code === 'EISDIR') return errorResult(`Path is a directory, not a file: ${filePath}`)
  if (code === 'EACCES' || code === 'EPERM') return errorResult(`Permission denied: ${filePath}`)
  if (code === 'EBUSY') return errorResult(`File is locked by another process: ${filePath}`)
  return errorResult(err instanceof Error ? err.message : String(err))
}

export async function writeFile(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const content = input.content as string
  const problem = pathError(input.file_path, 'file_path')
  if (problem) return errorResult(problem)
  const filePath = resolveToolPath(input.file_path as string, context?.cwd)
  if (typeof content !== 'string') return errorResult('content is required')
  if (invalidUnicode(content)) return errorResult('Invalid Unicode in Write content.')

  return withFileAccess(filePath, 'write', context?.signal, async () => {
    const size = await writeContents(filePath, content, context)
    return textResult('Successfully wrote ' + size + ' bytes to ' + filePath)
  }).catch(err => fsError(err, filePath))
}

export async function editFile(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const problem = pathError(input.file_path, 'file_path')
  if (problem) return errorResult(problem)
  const filePath = resolveToolPath(input.file_path as string, context?.cwd)
  const oldString = input.old_string as string
  const newString = input.new_string as string
  const replaceAll = input.replace_all === true

  if (typeof oldString !== 'string') return errorResult('old_string is required')
  if (typeof newString !== 'string') return errorResult('new_string is required')
  if (invalidUnicode(oldString) || invalidUnicode(newString)) return errorResult('Invalid Unicode in edit parameters.')
  if (oldString === newString) {
    return errorResult('No changes to make: old_string and new_string are exactly the same.')
  }

  return withFileAccess(filePath, 'write', context?.signal, async () => {
    let stat: fs.Stats
    try {
      stat = await fsp.stat(filePath)
    } catch (err) {
      // Native Edit: an empty old_string creates a new file.
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT' && oldString === '') {
        if (Buffer.byteLength(newString) > MAX_READ_BYTES) return errorResult(EDIT_SIZE_ERROR)
        await createFile(filePath, newString, context)
        return textResult(`The file ${filePath} has been created successfully.`)
      }
      throw err
    }
    if (stat.size > MAX_READ_BYTES) {
      return errorResult(
        `File too large to edit (${Math.round(stat.size / 1024 / 1024)} MB > ${MAX_READ_BYTES / 1024 / 1024} MB limit)`,
      )
    }

    return editExistingFile(filePath, stat, oldString, newString, replaceAll, context)
  }).catch(err => fsError(err, filePath))
}

const GLOB_SHOWN = GLOB_DISPLAY_LIMIT

/** A filesystem root (`/`, `C:\`, `C:/`) — an unbounded glob from here walks the
 *  whole drive. Real globs are project-scoped. */
function isFsRoot(p: string): boolean {
  return /^([a-zA-Z]:[\\/]?|[\\/])$/.test(p.trim())
}

export async function globSearch(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const pattern = input.pattern
  if (typeof pattern !== 'string' || !pattern) return errorResult('pattern is required and must be a non-empty string')
  const problem = pathError(input.path, 'path')
  if (problem) return errorResult(problem)

  const basePath = input.path
    ? resolveToolPath(input.path as string, context?.cwd)
    : resolveWorkingDirectory(context?.cwd)
  const query = globQuery(pattern, basePath)

  // Refuse an unbounded walk from a filesystem root — `Glob("**", "C:\\")` would
  // enumerate + stat millions of entries (minutes of work, hundreds of MB).
  if (isFsRoot(query.base) && /^\/?\*+(?:\/\*+)*\/?$/.test(query.pattern.trim())) {
    return errorResult('Refusing an unbounded glob from a filesystem root — scope `path` to a project or narrow the pattern.')
  }
  try {
    if (!(await fsp.stat(query.base)).isDirectory()) return errorResult(`Path is not a directory: ${query.base}`)
  } catch (err) {
    return fsError(err, query.base)
  }

  try {
    const { files: listed, capped } = await listGlob(query, MAX_GLOB_LISTED, context?.signal, context?.onProgress)
    // Files the user's Read deny rules cover are not shown, not even by name.
    const denied = userReadDenyFilter(context?.cwd)
    const files = denied ? await visiblePaths(listed, denied, context?.signal) : listed
    const sorted = await newestPaths(files, GLOB_SHOWN, context?.signal, context?.onProgress)
    // Like native Glob, return at most GLOB_SHOWN paths, but newest first and
    // with the number of the rest, so a broad pattern costs ~100 lines of
    // context instead of thousands.
    const display = searchPathDisplay(input.relative_paths === true ? context?.cwd : undefined)
    const shown = sorted.map((p) => display(path.normalize(p)))
    const suffix = capped
      ? '\n[Listing incomplete. Only the newest visible files from the scanned portion are shown. Narrow the pattern or path.]'
      : files.length > GLOB_SHOWN
        ? `\n(Showing the ${GLOB_SHOWN} most recently modified of ${files.length} matching files. Use a more specific pattern or path for the rest.)`
        : ''
    return textResult((shown.join('\n') || 'No files found') + suffix)
  } catch (err: unknown) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }
}
