import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const providers = vi.hoisted(() => ({ native: vi.fn(), plugin: vi.fn(), execute: vi.fn(), request: vi.fn() }))
vi.mock('vscode', () => ({
  languages: { getDiagnostics: providers.native },
  Uri: { file: (file: string) => ({ fsPath: file }) },
  Position: class { constructor(public line: number, public character: number) {} },
  commands: { executeCommand: providers.execute },
}))
vi.mock('../../plugin-lsp', () => ({ pluginLspManager: { getDiagnostics: providers.plugin, request: providers.request } }))
import { lspDiagnostics, lspHover, lspDefinition, lspReferences } from './lsp'

beforeEach(() => { providers.native.mockReturnValue([]); providers.plugin.mockResolvedValue([]); providers.request.mockResolvedValue([]); providers.execute.mockResolvedValue([]) })
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

it.each([lspHover, lspDefinition, lspReferences])('%s distinguishes valid empty results, provider failure and timeout', async tool => {
  const input = { file: path.resolve('ordinary.ts') }
  for (const empty of [[], undefined]) {
    providers.execute.mockResolvedValue(empty)
    const result = await tool(input)
    expect(result.isError).not.toBe(true)
    expect(result.content[0].text).toMatch(/No .* (found|available)/i)
    expect(result.content[0].text).not.toMatch(/no LSP server/i)
  }
  providers.request.mockRejectedValue(new Error('plugin transport failed'))
  providers.execute.mockResolvedValue(tool === lspHover
    ? [{ contents: ['native fallback result'] }]
    : [{ uri: input.file, range: { startLine: 0, startChar: 0, endLine: 0, endChar: 0 } }])
  const recovered = await tool(input)
  expect(recovered.isError).not.toBe(true)
  expect(recovered.content[0].text).toContain(tool === lspHover ? 'native fallback result' : input.file)
  providers.execute.mockRejectedValue(new Error('native provider failed'))
  const failed = await tool(input)
  expect(failed.isError).toBe(true)
  expect(failed.content[0].text).toContain('native provider failed')
  expect(failed.content[0].text).toContain('plugin transport failed')
  vi.useFakeTimers()
  providers.request.mockResolvedValue([])
  providers.execute.mockImplementation(() => new Promise(() => {}))
  const pending = tool(input)
  await vi.advanceTimersByTimeAsync(15_000)
  const timed = await pending
  expect(timed.isError).toBe(true)
  expect(timed.content[0].text).toMatch(/timed out/i)
  expect(timed.content[0].text).not.toMatch(/no LSP server/i)
})

it('keeps native zero-based and plugin one-based severities when combining diagnostics', async () => {
  const diagnostics = (source: string, first: number) => Array.from({ length: 4 }, (_, index) => ({
    severity: first + index, source, message: `${source}-${index}`, code: index,
    range: { start: { line: index, character: 2 } },
  }))
  const native = diagnostics('native', 0), plugin = diagnostics('plugin', 1)
  providers.native.mockReturnValue(native)
  providers.plugin.mockResolvedValue(plugin)
  const file = path.resolve('severity.proof')
  const result = await lspDiagnostics({ file }, { tabId: 'owner-tab' } as any)
  const labels = ['Error', 'Warning', 'Info', 'Hint']
  expect(result.content[0].text?.split('\n')).toEqual(['native', 'plugin'].flatMap(source =>
    labels.map((label, index) => `[${label}] ${file}:${index + 1}:3 ${source}-${index} (${source}) [${index}]`)))
  expect(providers.plugin).toHaveBeenCalledWith(file, 'owner-tab')
  expect(plugin.map(d => d.severity)).toEqual([1, 2, 3, 4])
})

it('defaults missing plugin severity to Error and preserves native fallback after plugin failure', async () => {
  const file = path.resolve('fallback.proof')
  providers.plugin.mockResolvedValue([{ message: 'unspecified', code: { value: 'fixture' } }])
  expect((await lspDiagnostics({ file })).content[0].text)
    .toBe(`[Error] ${file}:1:1 unspecified [{"value":"fixture"}]`)
  providers.plugin.mockRejectedValue(new Error('synthetic provider failure'))
  providers.native.mockReturnValue([{ severity: 1, message: 'native warning' }])
  const partial = await lspDiagnostics({ file })
  expect(partial.isError).toBe(true)
  expect(partial.content[0].text).toContain(`[Warning] ${file}:1:1 native warning`)
  expect(partial.content[0].text).toContain('synthetic provider failure')
  providers.native.mockReturnValue([])
  const failed = await lspDiagnostics({ file })
  expect(failed.isError).toBe(true)
  expect(failed.content[0].text).toContain('synthetic provider failure')
})

it.each(['native', 'plugin', 'timeout'])('retains diagnostics and reports the unavailable %s contribution', async failure => {
  providers.native.mockReturnValue([{ message: 'native finding' }])
  providers.plugin.mockResolvedValue([{ message: 'plugin finding' }])
  if (failure === 'native') providers.native.mockImplementation(() => { throw new Error('native sync failed') })
  else if (failure === 'plugin') providers.plugin.mockRejectedValue(new Error('plugin start failed'))
  else { vi.useFakeTimers(); providers.plugin.mockImplementation(() => new Promise(() => {})) }
  const pending = lspDiagnostics({ file: path.resolve('partial.proof') })
  if (failure === 'timeout') await vi.advanceTimersByTimeAsync(15_000)
  const result = await pending
  expect(result.isError).toBe(true)
  expect(result.content[0].text).toContain(failure === 'native' ? 'plugin finding' : 'native finding')
  expect(result.content[0].text).toMatch(failure === 'timeout' ? /timed out/i : new RegExp(`${failure} .* failed`))
})

it('reports native diagnostic exceptions and bounded plugin diagnostic failures instead of empty success', async () => {
  const input = { file: path.resolve('failure.proof') }
  providers.native.mockImplementation(() => { throw new Error('native diagnostics crashed') })
  const native = await lspDiagnostics(input)
  expect(native.isError).toBe(true)
  expect(native.content[0].text).toContain('native diagnostics crashed')
  providers.native.mockReturnValue([])
  providers.plugin.mockImplementation(() => new Promise(() => {}))
  vi.useFakeTimers()
  const pending = lspDiagnostics(input)
  await vi.advanceTimersByTimeAsync(15_000)
  const timed = await pending
  expect(timed.isError).toBe(true)
  expect(timed.content[0].text).toMatch(/timed out/i)
})
