// MCP LSP tools — KaminIDE VSIX adapter.
//
// KaminIDE hosts language servers through its extension host. These tools reach
// the live providers via the canonical `vscode.execute*Provider` commands
// (registered host-side in src/exthost/lsp-commands.ts) and `vscode.languages
// .getDiagnostics`. Empty results do not prove provider absence. Keep successful
// emptiness distinct from provider failures and timeouts.
import path from 'path'
import * as vscode from 'vscode'
import type { McpResult, ToolContext } from '../tool-registry'
import { pluginLspManager } from '@kamin/bridge-host/main/plugin-lsp'
import { errorResult, textResult } from '@kamin/bridge-host/main/mcp/tool-result'

interface LocationDto { uri: string; range: { startLine: number; startChar: number; endLine: number; endChar: number } }
interface HoverDto { contents: string[]; range?: { startLine: number; startChar: number; endLine: number; endChar: number } }

function requireAbsolutePath(input: Record<string, unknown>, key = 'file'): string | null {
  const raw = input[key]
  if (typeof raw !== 'string' || !raw) return null
  return path.isAbsolute(raw) ? raw : null
}

function positionOf({ line = 0, character = 0 }: Record<string, unknown>) {
  if (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 0 ||
      typeof character !== 'number' || !Number.isSafeInteger(character) || character < 0) return null
  return { line, character }
}
const INVALID_POSITION = 'line and character must be non-negative integers (zero-based)'

export async function lspDiagnostics(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  // getDiagnostics is real host-side — returns raw vscode.Diagnostic objects an
  // extension has already published for this file (empty is legitimate, not an
  // error: the LSP may not have loaded a file the user never opened).
  // LSP uses 1..4; vscode.DiagnosticSeverity uses 0..3. Normalize only
  // plugin results so native diagnostics retain their existing labels.
  let nativeCount = 0
  const { values: combined, errors } = await queryProviders<any>([
    async () => {
      const rows = vscode.languages.getDiagnostics(vscode.Uri.file(file))
      nativeCount = rows.length
      return rows
    },
    async signal => {
      const rows = await pluginLspManager.getDiagnostics(file, context?.tabId, signal)
      if (rows.some(row => !row || typeof row !== 'object')) throw new Error('Invalid plugin diagnostic')
      return rows
    },
  ], context?.signal, true)
  if (!combined.length && errors.length) return errorResult(errors.join('\n'))
  if (combined.length === 0) return textResult(`No diagnostics for ${file}.`)
  const sev = ['Error', 'Warning', 'Info', 'Hint']
  return rowsResult(combined, context, (d, index) => {
    const line = (d.range?.start?.line ?? 0) + 1
    const col = (d.range?.start?.character ?? 0) + 1
    const severity = d.severity
    const base = index < nativeCount ? 0 : 1
    const label = sev[typeof severity === 'number' ? severity - base : 0] ?? 'Error'
    const src = d.source ? ` (${d.source})` : ''
    const code = d.code != null ? ` [${typeof d.code === 'object' ? JSON.stringify(d.code) : String(d.code)}]` : ''
    return `[${label}] ${file}:${line}:${col} ${d.message ?? ''}${src}${code}`
  }, errors)
}

// Each provider has a deadline. A successful fallback can recover a failure;
// otherwise retain every actual failure instead of inventing server absence.
const LSP_TIMEOUT_MS = 15_000
async function queryProviders<T>(
  providers: Array<(signal: AbortSignal) => Promise<T[] | undefined>>,
  signal?: AbortSignal,
  collect = false,
): Promise<{ values: T[]; errors: string[] }> {
  const errors: string[] = []
  let combined: T[] = []
  for (const provider of providers) {
    const controller = new AbortController()
    let interrupt!: (reason: unknown) => void
    const cancel = () => interrupt(signal?.reason)
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      signal?.throwIfAborted()
      // Stop waiting even when a provider ignores cancellation or is still starting up.
      const interrupted = new Promise<never>((_, reject) => {
        interrupt = reason => {
          reject(reason)
          controller.abort(reason)
        }
        timer = setTimeout(() => interrupt(new Error('LSP provider timed out after 15 seconds')), LSP_TIMEOUT_MS)
      })
      signal?.addEventListener('abort', cancel, { once: true })
      const values = await Promise.race([interrupted, provider(controller.signal)])
      signal?.throwIfAborted()
      if (values?.length) {
        if (!collect) return { values, errors: [] }
        combined = combined.length ? combined.concat(values) : values
      }
    } catch (error) {
      if (signal?.aborted) return { values: [], errors: [String(signal.reason ?? 'LSP request cancelled')] }
      errors.push(error instanceof Error ? error.message : String(error))
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', cancel)
    }
  }
  return { values: combined, errors }
}

// Stop before formatting the rest of a large provider response. Count JSON
// escapes and UTF-8 bytes, leaving room for the result envelope and notice.
function rowsResult<T>(values: T[], context: ToolContext | undefined, format: (row: T, index: number) => string, errors: string[] = []): McpResult {
  const lines: string[] = []
  let remaining = (context?.resultByteLimit ?? Infinity) - 1024
  let failure = errors.length ? '\n\nDiagnostics incomplete:\n' + errors.join('\n') : ''
  if (failure) {
    const size = failure.length > remaining ? Infinity : Buffer.byteLength(JSON.stringify(failure))
    if (size > remaining) failure = '\n\nDiagnostics incomplete. Provider error exceeds the response limit.'
    else remaining -= size
  }
  for (const value of values) {
    const line = format(value, lines.length)
    // The two JSON quotes account for the escaped newline between rows.
    if (remaining !== Infinity) remaining -= line.length > remaining ? Infinity : Buffer.byteLength(JSON.stringify(line))
    if (remaining < 0) {
      lines.push('[Response limit reached. Showing ' + lines.length + ' of ' + values.length + ' rows.]')
      return errorResult(lines.join('\n') + failure)
    }
    lines.push(line)
  }
  const text = lines.join('\n')
  return failure ? errorResult(text + failure) : textResult(text)
}

function queryResult<T>({ values, errors }: { values: T[]; errors: string[] }, empty: string, format: (values: T[]) => McpResult): McpResult {
  if (values.length) return format(values)
  return errors.length ? errorResult(errors.join('\n')) : textResult(empty)
}

function hoverText(contents: any): string {
  const values = Array.isArray(contents) ? contents : [contents]
  return values.map((value) => {
    if (typeof value === 'string') return value
    if (value && typeof value.value === 'string') return value.value
    return ''
  }).filter(Boolean).join('\n')
}

export async function lspHover(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  const position = positionOf(input)
  if (!position) return errorResult(INVALID_POSITION)
  const { line, character } = position
  const uri = vscode.Uri.file(file)
  const pos = new vscode.Position(line, character)
  const result = await queryProviders<string>([
    async signal => (await pluginLspManager.request(file, 'textDocument/hover', { position }, context?.tabId, signal))
      .map(result => hoverText(result?.contents)).filter(value => value.trim()),
    async signal => ((await vscode.commands.executeCommand<HoverDto[]>('vscode.executeHoverProvider', uri, pos, signal)) ?? [])
      .map(result => hoverText(result.contents)).filter(value => value.trim()),
  ], context?.signal)
  return queryResult(result, `No hover information found for ${file}.`,
    values => textResult(`Hover at ${file}:${line + 1}:${character + 1}\n\n${values.join('\n\n')}`))
}

async function locations(command: string, file: string, line: number, character: number, signal: AbortSignal): Promise<LocationDto[]> {
  const uri = vscode.Uri.file(file)
  const pos = new vscode.Position(line, character)
  return (await vscode.commands.executeCommand<LocationDto[]>(command, uri, pos, signal)) ?? []
}

type PluginRange = { start?: { line?: number; character?: number } }
type LocationRow = LocationDto | { uri: string; range: PluginRange } | { targetUri: string; targetSelectionRange: PluginRange }

function formatLocation(row: LocationRow): string {
  const link = 'targetSelectionRange' in row
  const uri = link ? row.targetUri : row.uri
  const range = link ? row.targetSelectionRange : row.range
  if ('startLine' in range) return `${uri}:${(range.startLine ?? 0) + 1}:${(range.startChar ?? 0) + 1}`
  const start = range.start
  return `${uri}:${(start?.line ?? 0) + 1}:${(start?.character ?? 0) + 1}`
}

function isLocation(item: any): item is LocationRow {
  if (!item || typeof item !== 'object') return false
  const link = 'targetSelectionRange' in item
  const uri = link ? item.targetUri : item.uri
  const range = link ? item.targetSelectionRange : item.range
  return typeof uri === 'string' && !!range && typeof range === 'object'
}

// The usual single server already returned a flat list. Validate it without
// duplicating it, and defer reading coordinates until we can send the row.
function pluginLocations(results: any[]): LocationRow[] {
  const items = results.length === 1 && Array.isArray(results[0]) ? results[0] : results.flat()
  return items.every(isLocation) ? items : items.filter(isLocation)
}

export async function lspDefinition(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  const position = positionOf(input)
  if (!position) return errorResult(INVALID_POSITION)
  const { line, character } = position
  const result = await queryProviders<LocationRow>([
    async signal => pluginLocations(await pluginLspManager.request(file, 'textDocument/definition', { position }, context?.tabId, signal)),
    signal => locations('vscode.executeDefinitionProvider', file, line, character, signal),
  ], context?.signal)
  return queryResult(result, `No definitions found for ${file}.`, values => rowsResult(values, context, formatLocation))
}

export async function lspReferences(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  const position = positionOf(input)
  if (!position) return errorResult(INVALID_POSITION)
  const { line, character } = position
  const result = await queryProviders<LocationRow>([
    async signal => pluginLocations(await pluginLspManager.request(file, 'textDocument/references', {
      position, context: { includeDeclaration: true },
    }, context?.tabId, signal)),
    signal => locations('vscode.executeReferenceProvider', file, line, character, signal),
  ], context?.signal)
  return queryResult(result, `No references found for ${file}.`, values => rowsResult(values, context, formatLocation))
}
