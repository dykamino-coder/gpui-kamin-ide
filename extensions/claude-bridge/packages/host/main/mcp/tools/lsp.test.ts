import { getEventListeners } from 'node:events'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const providers = vi.hoisted(() => ({ native: vi.fn(), plugin: vi.fn(), execute: vi.fn(), request: vi.fn(), registered: vi.fn() }))
vi.mock('vscode', () => ({
  languages: { getDiagnostics: providers.native },
  Uri: { file: (file: string) => ({ fsPath: file }) },
  Position: class { constructor(public line: number, public character: number) {} },
  commands: { executeCommand: (command: string, ...args: unknown[]) =>
    command === '_kaminide.hasLanguageProvider' ? providers.registered(...args) : providers.execute(command, ...args) },
}))
vi.mock('../../plugin-lsp', () => ({ pluginLspManager: { getDiagnostics: providers.plugin, request: providers.request } }))
import { lspDiagnostics, lspHover, lspDefinition, lspReferences } from './lsp'

beforeEach(() => { providers.native.mockReturnValue([]); providers.plugin.mockResolvedValue([]); providers.request.mockResolvedValue([]); providers.execute.mockResolvedValue([]); providers.registered.mockResolvedValue(true) })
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

it.each([[lspHover, 'hover'], [lspDefinition, 'definition'], [lspReferences, 'references']] as const)('%s reports an unserved file as an error, not as an empty result', async (tool, kind) => {
  const file = path.resolve('unserved.ts')
  providers.request.mockResolvedValue(undefined)
  providers.registered.mockResolvedValue(false)
  const nobody = await tool({ file })
  expect(nobody.isError).toBe(true)
  expect(nobody.content[0].text).toMatch(/No language server provides .*unserved\.ts/)
  expect(providers.registered).toHaveBeenCalledWith({ fsPath: file }, kind)
  expect(providers.execute).not.toHaveBeenCalled()
  // Either side that serves the file and found nothing makes it a real empty answer.
  for (const [plugin, native] of [[[null], false], [undefined, true]] as const) {
    providers.request.mockResolvedValue(plugin)
    providers.registered.mockResolvedValue(native)
    const empty = await tool({ file })
    expect(empty.isError).not.toBe(true)
    expect(empty.content[0].text).toMatch(/^No .* found for /)
  }
  // A server that failed is reported as that failure.
  providers.request.mockRejectedValue(new Error('server did not start'))
  providers.registered.mockResolvedValue(false)
  const failed = await tool({ file })
  expect(failed.isError).toBe(true)
  expect(failed.content[0].text).toBe('Error: server did not start')
})

it('says diagnostics are unavailable instead of reporting an unchecked file as clean', async () => {
  const file = path.resolve('unchecked.ts')
  providers.plugin.mockResolvedValue(undefined)
  const unchecked = await lspDiagnostics({ file })
  expect(unchecked.isError).toBe(true)
  expect(unchecked.content[0].text).toMatch(/unavailable .* does not mean the file has no errors/)
  providers.plugin.mockResolvedValue([])
  const clean = await lspDiagnostics({ file })
  expect(clean.isError).not.toBe(true)
  expect(clean.content[0].text).toBe(`No diagnostics for ${file}.`)
  providers.plugin.mockResolvedValue(undefined)
  providers.native.mockReturnValue([{ severity: 0, message: 'native finding' }])
  const native = await lspDiagnostics({ file })
  expect(native.isError).not.toBe(true)
  expect(native.content[0].text).toContain('native finding')
})

it.each([lspHover, lspDefinition, lspReferences])('%s rejects invalid positions before calling a provider', async tool => {
  const file = path.resolve('position.ts')
  for (const position of [{ line: -1 }, { line: 1.5 }, { line: 0, character: Infinity }, { line: 2, character: '1' }]) {
    expect((await tool({ file, ...position })).isError).toBe(true)
  }
  expect(providers.request).not.toHaveBeenCalled()
  expect(providers.execute).not.toHaveBeenCalled()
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
  expect(providers.plugin).toHaveBeenCalledWith(file, 'owner-tab', expect.any(AbortSignal))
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

it.each([lspHover, lspDefinition, lspReferences, lspDiagnostics])('%s skips all providers when cancelled', async tool => {
  const task = new AbortController()
  task.abort(new Error('request cancelled'))
  const result = await tool({ file: path.resolve('cancel.ts') }, { signal: task.signal })
  expect(result.isError).toBe(true)
  expect(result.content[0].text).toContain('request cancelled')
  for (const provider of Object.values(providers)) expect(provider).not.toHaveBeenCalled()
})

it('cancels a running plugin query without starting a native fallback or keeping its timer', async () => {
  vi.useFakeTimers()
  providers.request.mockImplementation(() => new Promise(() => {}))
  const task = new AbortController()
  const pending = lspHover({ file: path.resolve('cancel.ts') }, { signal: task.signal })
  task.abort(new Error('request cancelled'))
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
  expect((await pending).content[0].text).toContain('request cancelled')
  expect(providers.execute).not.toHaveBeenCalled()
})

it('aborts plugin work at the provider deadline and still allows native fallback', async () => {
  vi.useFakeTimers()
  providers.request.mockImplementation(() => new Promise(() => {}))
  providers.execute.mockResolvedValue([{ contents: ['native'] }])
  const pending = lspHover({ file: path.resolve('slow.ts') })
  await vi.advanceTimersByTimeAsync(15_000)
  expect((await pending).content[0].text).toContain('native')
  expect(providers.request.mock.calls[0]![4]?.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it.each([lspHover, lspDefinition, lspReferences])('%s forwards cancellation to a running host provider', async tool => {
  vi.useFakeTimers()
  const task = new AbortController()
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  providers.execute.mockImplementation(() => {
    started()
    return new Promise(() => {})
  })
  const pending = tool({ file: path.resolve('native.ts') }, { signal: task.signal })
  await ready
  const signal = providers.execute.mock.calls[0]![3] as AbortSignal
  expect(signal.aborted).toBe(false)
  task.abort()
  expect((await pending).isError).toBe(true)
  expect(signal.aborted).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
})

it('detaches cancellation listeners after a successful response', async () => {
  const task = new AbortController()
  providers.request.mockResolvedValue([{ contents: 'done' }])
  const result = await lspHover({ file: path.resolve('done.ts') }, { signal: task.signal })
  expect(result.content[0].text).toContain('done')
  const signal = providers.request.mock.calls[0]![4] as AbortSignal
  expect(getEventListeners(task.signal, 'abort')).toHaveLength(0)
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
  task.abort()
  expect(signal.aborted).toBe(false)
})

it.each([lspDefinition, lspReferences, lspDiagnostics])('%s skips conversion beyond the budget for plugin results', async tool => {
  const file = path.resolve('plugin.ts')
  let reads = 0
  const range = { get start() { reads++; return { line: 4, character: 2 } } }
  const diagnostic = { get severity() { reads++; return 2 }, message: 'warning' }
  const location = { targetUri: file, targetSelectionRange: range }
  providers.plugin.mockResolvedValue(Array(4000).fill(diagnostic))
  providers.request.mockResolvedValue([[null, {}, ...Array(4000).fill(location)]])
  const result = await tool({ file }, { resultByteLimit: 4096 })
  expect(result.isError).toBe(true)
  expect(result.content[0].text).toContain('of 4000')
  expect(result.content[0].text).toContain(tool === lspDiagnostics ? 'Warning' : file + ':5:3')
  expect(reads).toBeLessThan(4000)
})

it('accepts frozen location lists and mixed single, multiple and empty replies', async () => {
  const file = path.resolve('mixed.ts')
  const first = { uri: 'file:///a', range: { start: { line: 1, character: 2 } } }
  const second = { targetUri: 'file:///b', targetSelectionRange: { start: { line: 3, character: 4 } } }
  for (const results of [[Object.freeze([first, second])], [first, null, [second, {}]]]) {
    providers.request.mockResolvedValue(results)
    const result = await lspReferences({ file })
    expect(result.content[0].text).toBe('file:///a:2:3\nfile:///b:4:5')
  }
})

it('reports malformed plugin diagnostics while retaining native results', async () => {
  providers.native.mockReturnValue([{ severity: 1, message: 'native warning' }])
  providers.plugin.mockResolvedValue([null])
  const result = await lspDiagnostics({ file: path.resolve('malformed.ts') })
  expect(result.isError).toBe(true)
  expect(result.content[0].text).toContain('native warning')
  expect(result.content[0].text).toContain('Invalid plugin diagnostic')
})

it('keeps large diagnostics usable without spreading provider rows onto the stack', async () => {
  const file = path.resolve('many.ts')
  providers.native.mockReturnValue(Array(160000).fill({ message: 'Ж😀' + '"\\'.repeat(8) }))
  const result = await lspDiagnostics({ file }, { resultByteLimit: 4096 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('Ж😀')
  expect(result.content[0]?.text).toContain('of 160000')
  expect(result.content[0]?.text).not.toMatch(/stack/i)
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096)
})

it.each([lspDefinition, lspReferences])('%s stops formatting locations at the delivery budget', async tool => {
  const file = path.resolve('locations.ts')
  let formatted = 0
  const row = { get uri() { formatted++; return file }, range: { startLine: 8, startChar: 1 } }
  providers.execute.mockResolvedValue(Array(4000).fill(row))
  const result = await tool({ file }, { resultByteLimit: 4096 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain(file + ':9:2')
  expect(result.content[0]?.text).toContain('of 4000')
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096)
  expect(formatted).toBeLessThan(4000)
})

it('keeps diagnostics when the other provider returns an oversized error', async () => {
  providers.native.mockReturnValue([{ message: 'known issue' }])
  providers.plugin.mockRejectedValue(new Error('Ж'.repeat(5000)))
  const result = await lspDiagnostics({ file: path.resolve('test.ts') }, { resultByteLimit: 4096 })
  expect(result.isError).toBe(true)
  expect(result.content[0]?.text).toContain('known issue')
  expect(result.content[0]?.text).toContain('Diagnostics incomplete')
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(4096)
})
