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
import { pluginLspManager } from '../../plugin-lsp'
import { errorResult } from '../tool-result'

interface LocationDto { uri: string; range: { startLine: number; startChar: number; endLine: number; endChar: number } }
interface HoverDto { contents: string[]; range?: { startLine: number; startChar: number; endLine: number; endChar: number } }

function textResult(text: string): McpResult {
  return { content: [{ type: 'text', text }] }
}

function requireAbsolutePath(input: Record<string, unknown>, key = 'file'): string | null {
  const raw = input[key]
  if (typeof raw !== 'string' || !raw) return null
  return path.isAbsolute(raw) ? raw : null
}

const parseLine = (input: Record<string, unknown>): number => Math.max(0, Number(input.line ?? 0) || 0)
const parseChar = (input: Record<string, unknown>): number => Math.max(0, Number(input.character ?? 0) || 0)

export async function lspDiagnostics(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  // getDiagnostics is real host-side — returns raw vscode.Diagnostic objects an
  // extension has already published for this file (empty is legitimate, not an
  // error: the LSP may not have loaded a file the user never opened).
  // LSP uses 1..4; vscode.DiagnosticSeverity uses 0..3. Normalize only
  // plugin results so native diagnostics retain their existing labels.
  const { values: combined, errors } = await queryProviders<any>([
    async () => vscode.languages.getDiagnostics(vscode.Uri.file(file)),
    async () => (await pluginLspManager.getDiagnostics(file, context?.tabId)).map(d => ({
      ...d, severity: typeof d.severity === 'number' ? d.severity - 1 : undefined,
    })),
  ], true)
  if (!combined.length && errors.length) return errorResult(errors.join('\n'))
  if (combined.length === 0) return textResult(`No diagnostics for ${file}.`)
  const sev = ['Error', 'Warning', 'Info', 'Hint']
  const lines = combined.map((d) => {
    const line = (d.range?.start?.line ?? 0) + 1
    const col = (d.range?.start?.character ?? 0) + 1
    const label = sev[typeof d.severity === 'number' ? d.severity : 0] ?? 'Error'
    const src = d.source ? ` (${d.source})` : ''
    const code = d.code != null ? ` [${typeof d.code === 'object' ? JSON.stringify(d.code) : String(d.code)}]` : ''
    return `[${label}] ${file}:${line}:${col} ${d.message ?? ''}${src}${code}`
  })
  const text = lines.join('\n')
  return errors.length ? errorResult(`${text}\n\nDiagnostics incomplete:\n${errors.join('\n')}`) : textResult(text)
}

// Each provider has a deadline. A successful fallback can recover a failure;
// otherwise retain every actual failure instead of inventing server absence.
const LSP_TIMEOUT_MS = 15_000
async function queryProviders<T>(providers: Array<() => Promise<T[] | undefined>>, collect = false): Promise<{ values: T[]; errors: string[] }> {
  const errors: string[] = []
  const combined: T[] = []
  for (const provider of providers) {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const values = await Promise.race([provider(), new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('LSP provider timed out after 15 seconds')), LSP_TIMEOUT_MS)
      })])
      if (values?.length) {
        if (!collect) return { values, errors: [] }
        combined.push(...values)
      }
    } catch (error) { errors.push(error instanceof Error ? error.message : String(error)) }
    finally { clearTimeout(timer) }
  }
  return { values: combined, errors }
}

function queryResult<T>({ values, errors }: { values: T[]; errors: string[] }, empty: string, format: (values: T[]) => string): McpResult {
  if (values.length) return textResult(format(values))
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
  const line = parseLine(input), character = parseChar(input)
  const uri = vscode.Uri.file(file)
  const pos = new vscode.Position(line, character)
  const result = await queryProviders<string>([
    async () => (await pluginLspManager.request(file, 'textDocument/hover', { position: { line, character } }, context?.tabId))
      .map(result => hoverText(result?.contents)).filter(value => value.trim()),
    async () => ((await vscode.commands.executeCommand<HoverDto[]>('vscode.executeHoverProvider', uri, pos)) ?? [])
      .map(result => hoverText(result.contents)).filter(value => value.trim()),
  ])
  return queryResult(result, `No hover information found for ${file}.`,
    values => `Hover at ${file}:${line + 1}:${character + 1}\n\n${values.join('\n\n')}`)
}

async function locations(command: string, file: string, line: number, character: number): Promise<LocationDto[]> {
  const uri = vscode.Uri.file(file)
  const pos = new vscode.Position(line, character)
  return (await vscode.commands.executeCommand<LocationDto[]>(command, uri, pos)) ?? []
}

function formatLocations(locs: LocationDto[]): string {
  return locs.map((l) => `${l.uri}:${(l.range?.startLine ?? 0) + 1}:${(l.range?.startChar ?? 0) + 1}`).join('\n')
}

function normalizePluginLocations(results: any[]): LocationDto[] {
  return results.flatMap((result) => {
    const items = Array.isArray(result) ? result : result ? [result] : []
    return items.map((item: any) => {
      if (typeof item?.uri === 'string' && item.range) {
        return {
          uri: item.uri,
          range: {
            startLine: item.range.start?.line ?? 0,
            startChar: item.range.start?.character ?? 0,
            endLine: item.range.end?.line ?? 0,
            endChar: item.range.end?.character ?? 0,
          },
        }
      }
      if (typeof item?.targetUri === 'string' && item.targetSelectionRange) {
        return {
          uri: item.targetUri,
          range: {
            startLine: item.targetSelectionRange.start?.line ?? 0,
            startChar: item.targetSelectionRange.start?.character ?? 0,
            endLine: item.targetSelectionRange.end?.line ?? 0,
            endChar: item.targetSelectionRange.end?.character ?? 0,
          },
        }
      }
      return null
    }).filter((value: LocationDto | null): value is LocationDto => value !== null)
  })
}

export async function lspDefinition(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  const line = parseLine(input), character = parseChar(input)
  const result = await queryProviders<LocationDto>([
    async () => normalizePluginLocations(await pluginLspManager.request(file, 'textDocument/definition', { position: { line, character } }, context?.tabId)),
    () => locations('vscode.executeDefinitionProvider', file, line, character),
  ])
  return queryResult(result, `No definitions found for ${file}.`, formatLocations)
}

export async function lspReferences(input: Record<string, unknown>, context?: ToolContext): Promise<McpResult> {
  const file = requireAbsolutePath(input)
  if (!file) return errorResult('file must be an absolute path')
  const line = parseLine(input), character = parseChar(input)
  const result = await queryProviders<LocationDto>([
    async () => normalizePluginLocations(await pluginLspManager.request(file, 'textDocument/references', {
      position: { line, character }, context: { includeDeclaration: true },
    }, context?.tabId)),
    () => locations('vscode.executeReferenceProvider', file, line, character),
  ])
  return queryResult(result, `No references found for ${file}.`, formatLocations)
}
