import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGY_EAGER_EXTRA_BYTES, antigravityToolLoading, declarationBytes } from './antigravity-eager-tools'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'
import { MCP_TOOLS } from './mcp-tools-defs'
import { isGatewaySchemaRead } from './native-media-read'

// What agy 1.5.24 did with up-front declarations over its budget (live chat
// 06.12 and clean-workspace probes): it kept the smallest ones until the budget
// was spent and dropped the rest. 44 KB is what it kept in the failing chat.
const AGY_KEPT_BYTES = 44 * 1024
function agyKeeps(source: CatalogSource, eager: string[]): Set<string> {
  const byName = new Map(sessionToolCatalog(source).tools.map((tool) => [tool.name, tool]))
  const kept = new Set<string>()
  let left = AGY_KEPT_BYTES
  for (const tool of eager.map((name) => byName.get(name)!).sort((a, b) => declarationBytes(a) - declarationBytes(b))) {
    const size = declarationBytes(tool)
    if (size > left) break
    left -= size
    kept.add(tool.name)
  }
  return kept
}

const BUILTINS = MCP_TOOLS.map((tool) => tool.name).filter((name) => !name.startsWith('preview_'))
const host = { tools: BUILTINS, platform: 'win32', place: 'the user machine' }
const external = (count: number, size: number) =>
  Array.from({ length: count }, (_, i) => ({
    name: `ext_${i}`,
    description: 'x'.repeat(size),
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  }))

describe('antigravityToolLoading', () => {
  it('keeps every declared built-in tool when external tools exceed agy budget', () => {
    // The owner profile: ~130 external tools (melty, browser, devtools, pencil).
    const source = { registeredTools: external(130, 400), host, engine: 'antigravity' } as CatalogSource
    const all = sessionToolCatalog(source).tools.map((tool) => tool.name)
    // Before the fix every catalog tool was marked eager and agy dropped Read & co.
    expect(agyKeeps(source, all).has('Read')).toBe(false)

    const { eager, onDemand } = antigravityToolLoading(source)
    const kept = agyKeeps(source, eager)
    for (const name of BUILTINS) expect(kept.has(name), name).toBe(true)
    expect(eager).toEqual(expect.arrayContaining(['EnterPlanMode', 'ExitPlanMode']))
    // Nothing disappears: every catalog tool is either up front or on demand.
    expect([...eager, ...onDemand].sort()).toEqual([...all].sort())
    expect(onDemand.length).toBeGreaterThan(0)
    const tools = new Map(sessionToolCatalog(source).tools.map((tool) => [tool.name, tool]))
    const extra = eager.filter((name) => !BUILTINS.includes(name) && !/PlanMode$/.test(name))
    expect(extra.reduce((sum, name) => sum + declarationBytes(tools.get(name)!), 0)).toBeLessThanOrEqual(
      AGY_EAGER_EXTRA_BYTES,
    )
  })

  it('loads a small catalog fully up front', () => {
    const source = { registeredTools: external(3, 100), host, engine: 'antigravity' } as CatalogSource
    const { eager, onDemand } = antigravityToolLoading(source)
    expect(onDemand).toEqual([])
    expect(eager).toEqual(sessionToolCatalog(source).tools.map((tool) => tool.name))
  })
})

describe('isGatewaySchemaRead', () => {
  it('accepts only schema files directly in the gateway schema directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-schema-'))
    const root = path.join(dir, 'mcp', 'bridge')
    fs.mkdirSync(path.join(root, 'nested'), { recursive: true })
    for (const file of ['Read.json', 'instructions.md', 'notes.txt', 'nested/x.json'])
      fs.writeFileSync(path.join(root, file), '{}')
    fs.writeFileSync(path.join(dir, 'secret.json'), '{}')
    expect(isGatewaySchemaRead(path.join(root, 'Read.json'), root)).toBe(true)
    expect(isGatewaySchemaRead(path.join(root, 'instructions.md'), root)).toBe(true)
    expect(isGatewaySchemaRead(path.join(root, 'notes.txt'), root)).toBe(false)
    expect(isGatewaySchemaRead(path.join(root, 'nested', 'x.json'), root)).toBe(false)
    expect(isGatewaySchemaRead(path.join(root, '..', '..', 'secret.json'), root)).toBe(false)
    expect(isGatewaySchemaRead('Read.json', root)).toBe(false)
    expect(isGatewaySchemaRead(path.join(root, 'missing.json'), root)).toBe(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
