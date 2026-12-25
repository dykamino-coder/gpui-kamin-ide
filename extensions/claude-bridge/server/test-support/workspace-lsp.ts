import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect } from 'vitest'
import type { Call } from './workspace-tools'
export { installLspPlugin } from '../../workspace/test/fixtures/lsp-plugin'
export { assertProcessStopped } from '../../workspace/test/fixtures/external-mcp'

export async function verifyLsp(project: string, trace: string, call: Call): Promise<number> {
  const file = path.join(project, 'проверка 1.proof')
  const location = pathToFileURL(file).href + ':2:3'
  const times = new Map<string, number[]>()
  let id = 1000
  async function run(name: string, expected: string) {
    const start = performance.now()
    const result = await call(id++, name, name === 'LspDiagnostics' ? { file } : { file, line: 1, character: 2 })
    const elapsed = performance.now() - start
    const text = result.content[0]!.text
    expect(result.isError, name + ' ' + text).not.toBe(true)
    expect(text, name).toContain(expected)
    if (!times.has(name)) times.set(name, [])
    times.get(name)!.push(elapsed)
  }
  for (let round = 0; round < 21; round++) {
    const value = 'значение ' + round
    fs.writeFileSync(file, value)
    await run('LspHover', 'fixture hover: ' + value)
    await Promise.all([
      run('LspDiagnostics', ':2:3 ' + value + ' (workspace-fixture)'),
      run('LspDefinition', location),
      run('LspReferences', location),
    ])
  }
  const rows = fs
    .readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  expect(new Set(rows.map((r) => r.pid)).size).toBe(1)
  expect(rows.filter((r) => r.method === 'textDocument/didOpen')).toHaveLength(1)
  expect(rows.filter((r) => r.method === 'textDocument/didChange')).toHaveLength(20)
  for (const [name, samples] of times) {
    const warm = samples.slice(1).sort((a, b) => a - b)
    console.log(JSON.stringify({ name, cold: samples[0], median: (warm[9]! + warm[10]!) / 2, p95: warm[18] }))
  }
  return rows[0].pid
}
