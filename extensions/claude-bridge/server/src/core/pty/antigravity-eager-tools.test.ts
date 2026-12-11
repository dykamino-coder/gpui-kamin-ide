import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { antigravityToolLoading, undeclaredBuiltins } from './antigravity-eager-tools'
import { bridgeToolGate } from './antigravity-tool-gate'
import { mcpToolsFor, WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'
import { MCP_TOOLS } from './mcp-tools-defs'
import type { PtySession } from '../types/pty'

const BUILTINS = MCP_TOOLS.map((tool) => tool.name).filter((name) => !name.startsWith('preview_'))
// Bridge's own tools that are always loaded up front: plan mode and the skills list.
const PLAN = ['EnterPlanMode', 'ExitPlanMode', WORKSPACE_SKILLS_TOOL.name]
const host = { tools: BUILTINS, platform: 'win32', place: 'the user machine' }
const external = (count: number, size: number, prefix = 'ext') =>
  Array.from({ length: count }, (_, i) => ({
    name: `${prefix}_${i}`,
    description: 'x'.repeat(size),
    inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
  }))
const source = (registeredTools: ReturnType<typeof external>, declared = host) =>
  ({ registeredTools, host: declared, engine: 'antigravity' }) as CatalogSource

describe('antigravityToolLoading', () => {
  it('loads exactly the declared built-ins and the Bridge tools up front, whatever the catalog', () => {
    const subsets = [BUILTINS, BUILTINS.filter((name) => !['Bash', 'PowerShell'].includes(name)), ['Read', 'Write']]
    for (const tools of subsets)
      for (const [count, size] of [
        [0, 0],
        [3, 50],
        [130, 400],
        [400, 4000],
      ] as const) {
        const declared = { ...host, tools: [...tools] }
        for (const registered of [external(count, size), external(count, size).reverse()]) {
          const catalog = sessionToolCatalog(source(registered, declared)).tools.map((tool) => tool.name)
          const { eager, onDemand } = antigravityToolLoading(source(registered, declared))
          const expected = catalog.filter((name) => tools.includes(name) || PLAN.includes(name))
          expect(eager).toEqual(expected)
          expect(onDemand).toEqual(catalog.filter((name) => !expected.includes(name)))
        }
      }
  })
})

describe('undeclaredBuiltins', () => {
  const builtins = mcpToolsFor(host)
  const declaredStore = (names: string[]) =>
    Buffer.from(
      builtins
        .filter((tool) => names.includes(tool.name))
        .map((tool) => `\u0012${tool.name}\u001a${tool.description}`)
        .join('\u0000'),
    )

  it('names the built-ins whose declaration agy did not store', () => {
    const kept = BUILTINS.filter((name) => !['Read', 'Edit', 'Bash'].includes(name))
    expect(undeclaredBuiltins(declaredStore(kept), builtins)).toEqual(['Read', 'Edit', 'Bash'])
    expect(undeclaredBuiltins(declaredStore(BUILTINS), builtins)).toEqual([])
  })

  it('does not guess when the store shows no built-in at all', () => {
    expect(undeclaredBuiltins(Buffer.alloc(0), builtins)).toBeUndefined()
    expect(undeclaredBuiltins(Buffer.from('mcp_bridge_Read mentioned only by the model'), builtins)).toBeUndefined()
  })
})

describe('bridgeToolGate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-gate-'))
  const root = path.join(dir, 'mcp', 'bridge')
  fs.mkdirSync(path.join(root, 'nested'), { recursive: true })
  // ext_9.json: another chat's tool — agy writes every chat's schemas into this one folder.
  for (const file of ['Read.json', 'ext_1.json', 'ext_9.json', 'instructions.md', 'notes.txt', 'nested/x.json'])
    fs.writeFileSync(path.join(root, file), '{}')
  fs.writeFileSync(path.join(dir, 'secret.json'), '{}')
  fs.mkdirSync(path.join(root, 'dir.json'))
  let linked = false
  try {
    fs.symlinkSync(path.join(dir, 'secret.json'), path.join(root, 'link.json'))
    linked = true
  } catch {
    // Windows without the symlink privilege: the traversal cases still cover escape.
  }
  const session = (permissionMode?: string) =>
    ({
      id: 's',
      registeredTools: external(2, 50),
      host,
      engine: 'antigravity',
      launchConfig: { permissionMode },
    }) as unknown as PtySession
  const gate = (call: unknown, mode?: string) => bridgeToolGate(session(mode), call, 'bridge', root, 'plan refusal')
  // agy 1.5.24 read_file takes {Path, StartLine, EndLine} (failing chat transcript, step 1).
  const read = (Path: string) => gate({ name: 'read_file', args: { Path, StartLine: 1, EndLine: 100 } }).decision
  const mcp = (ToolName: string, mode?: string) =>
    gate({ name: 'call_mcp_tool', args: { ServerName: 'bridge', ToolName, Arguments: {} } }, mode)

  it('allows reading only gateway schema files directly in the schema directory', () => {
    expect(read(path.join(root, 'Read.json'))).toBe('auto_approve')
    expect(read(path.join(root, 'instructions.md'))).toBe('auto_approve')
    expect(read(path.join(root, 'notes.txt'))).toBe('deny')
    expect(read(path.join(root, 'nested', 'x.json'))).toBe('deny')
    expect(read(path.join(root, 'dir.json'))).toBe('deny')
    expect(read(path.join(root, '..', '..', 'secret.json'))).toBe('deny')
    expect(read(path.join(root, 'missing.json'))).toBe('deny')
    expect(read('Read.json')).toBe('deny')
    if (linked) expect(read(path.join(root, 'link.json'))).toBe('deny')
  })

  it("reads only the schemas of this chat's own tools, not another chat's", () => {
    expect(read(path.join(root, 'ext_1.json'))).toBe('auto_approve')
    expect(read(path.join(root, 'ext_9.json'))).toBe('deny')
  })

  it('allows an offered gateway tool called on demand and refuses the rest', () => {
    expect(mcp('ext_1').decision).toBe('auto_approve')
    expect(mcp('Read').decision).toBe('auto_approve')
    expect(mcp('not_offered').decision).toBe('deny')
    expect(gate({ name: 'call_mcp_tool', args: { ServerName: 'other', ToolName: 'ext_1' } }).decision).toBe('deny')
    expect(gate({ name: 'mcp_bridge_ext_0', args: {} }).decision).toBe('auto_approve')
    expect(gate({ name: 'run_command', args: { CommandLine: 'ls' } }).decision).toBe('deny')
  })

  it('refuses a changing tool in plan mode, on demand or up front', () => {
    expect(mcp('Write', 'plan')).toEqual({ decision: 'deny', reason: 'plan refusal', planRefused: true })
    expect(gate({ name: 'mcp_bridge_ext_0', args: {} }, 'plan').decision).toBe('deny')
    expect(mcp('Read', 'plan').decision).toBe('auto_approve')
  })
})
