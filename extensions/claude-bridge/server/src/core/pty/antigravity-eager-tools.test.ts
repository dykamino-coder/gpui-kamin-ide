import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { antigravityToolLoading, undeclaredBuiltins } from './antigravity-eager-tools'
import { ownGatewaySchema } from './antigravity-schema-files'
import { bridgeToolGate } from './antigravity-tool-gate'
import { mcpToolsFor, WORKSPACE_SKILLS_TOOL } from './host-declaration'
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'
import { MCP_TOOLS } from '@kamin/bridge-contracts/mcp-tools'
import type { PtySession } from '../types/pty'

const BUILTINS = MCP_TOOLS.map((tool) => tool.name).filter((name) => !name.startsWith('preview_'))
const SERVER_TOOLS = [
  ...['EnterPlanMode', 'ExitPlanMode', WORKSPACE_SKILLS_TOOL.name],
  ...['project_sessions_list', 'project_session_read', 'project_session_subagents'],
]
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
  it('keeps the shared set, the 06.12 reservation and the plan tools eager and every other tool discoverable, whatever the catalog', () => {
    const upFront = [
      ...['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell', 'AskUserQuestion'],
      ...['BashOutput', 'KillShell', 'WebFetch', 'TodoList', 'TodoWrite'],
    ]
    const subsets = [
      MCP_TOOLS.map((t) => t.name),
      BUILTINS,
      BUILTINS.filter((name) => !['Bash', 'PowerShell'].includes(name)),
      ['Read', 'Write'],
    ]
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
          const { eager, onDemand } = antigravityToolLoading(source(registered, declared), 'lazy')
          const expected = catalog.filter(
            (name) => (tools.includes(name) && upFront.includes(name)) || SERVER_TOOLS.includes(name),
          )
          expect(eager).toEqual(expected)
          expect(onDemand).toEqual(catalog.filter((name) => !expected.includes(name)))
        }
      }
  })
})

it('keeps every input constraint and leaves on-demand and external schemas intact', () => {
  const registered = external(1, 30)
  const item = { type: 'string', description: 'Required by the external service' }
  const chat = source([{ ...registered[0]!, inputSchema: { type: 'object', properties: { q: item } } }])
  const { tools, builtinTools } = sessionToolCatalog(chat)
  const { onDemand } = antigravityToolLoading(chat, 'lazy')
  const schema = (name: string) => tools.find((tool) => tool.name === name)!.inputSchema
  const constraints = (input: unknown) =>
    JSON.stringify(input, (key, value) => (key === 'description' && typeof value === 'string' ? undefined : value))
  for (const tool of builtinTools) {
    expect(constraints(schema(tool.name))).toEqual(constraints(tool.inputSchema))
    if (onDemand.includes(tool.name)) expect(schema(tool.name)).toEqual(tool.inputSchema)
  }
  expect(schema('ext_0')).toEqual(chat.registeredTools[0]!.inputSchema)
  expect(schema('Bash')).toHaveProperty('properties.timeout.description')
})

describe('the 06.12 many-external-tools case, modelled', () => {
  const upFrontBytes = (registered: ReturnType<typeof external>) => {
    const { tools } = sessionToolCatalog(source(registered))
    const eager = new Set(antigravityToolLoading(source(registered), 'lazy').eager)
    return JSON.stringify(tools.filter((tool) => eager.has(tool.name))).length
  }

  it('declares the same small set up front with 0 or 400 large external tools', () => {
    const none = upFrontBytes(external(0, 0))
    expect(upFrontBytes(external(400, 4000))).toBe(none)
    expect(none).toBeLessThan(13 * 1024)
    const { eager, onDemand } = antigravityToolLoading(source(external(400, 4000)), 'lazy')
    for (const name of ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'PowerShell']) expect(eager).toContain(name)
    expect(onDemand.filter((name) => name.startsWith('ext_'))).toHaveLength(400)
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

  async function scan(db: Buffer, wal?: Buffer, signal?: AbortSignal) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-declarations-'))
    const file = path.join(dir, 'steps.db')
    try {
      fs.writeFileSync(file, db)
      if (wal) fs.writeFileSync(file + '-wal', wal)
      return await undeclaredBuiltins(file, builtins, signal)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  it('names only missing declarations and follows the WAL', async () => {
    const dropped = ['Read', 'Edit', 'Bash']
    const kept = declaredStore(BUILTINS.filter((name) => !dropped.includes(name)))
    expect(await scan(kept)).toEqual(dropped)
    expect(await scan(kept, declaredStore(dropped))).toEqual([])
    expect(await scan(declaredStore(BUILTINS))).toEqual([])
  })

  it('finds a marker split across reads, never across separate files', async () => {
    const read = declaredStore(['Read'])
    const rest = declaredStore(BUILTINS.filter((name) => name !== 'Read'))
    const split = read.indexOf(Buffer.from(builtins.find((t) => t.name === 'Read')!.description)) + 5
    expect(split).toBeGreaterThan(5)
    const head = Buffer.concat([Buffer.alloc(128 * 1024 - split), read.subarray(0, split)])
    const tail = Buffer.concat([read.subarray(split), rest])
    expect(await scan(Buffer.concat([head, tail]))).toEqual([])
    expect(await scan(head, tail)).toEqual(['Read'])
  })

  it('does not guess from missing, empty or cancelled journals or tool names alone', async () => {
    expect(await scan(Buffer.alloc(0))).toBeUndefined()
    expect(await scan(Buffer.from('mcp_bridge_Read mentioned only by the model'))).toBeUndefined()
    expect(await scan(declaredStore(BUILTINS), undefined, AbortSignal.abort())).toBeUndefined()
    expect(await undeclaredBuiltins(path.join(os.tmpdir(), 'missing-agy', 'no.db'), builtins)).toBeUndefined()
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

  it('can read and invoke every deferred tool with a large external catalog', () => {
    const chat = session()
    chat.registeredTools = external(400, 400)
    const schemas = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-catalog-'))
    const check = (name: string, args: unknown) =>
      bridgeToolGate(chat, { name, args }, 'bridge', schemas, 'plan').decision
    try {
      const { onDemand } = antigravityToolLoading(chat, 'lazy')
      expect(onDemand.length).toBeGreaterThan(400)
      const catalog = new Map(sessionToolCatalog(chat).tools.map((tool) => [tool.name, tool]))
      for (const ToolName of onDemand) {
        const Path = path.join(schemas, ToolName + '.json')
        fs.writeFileSync(Path, 'other chat')
        expect(check('read_file', { Path }), ToolName).toBe('auto_approve')
        const tool = catalog.get(ToolName)!
        expect(JSON.parse(ownGatewaySchema(chat, Path, schemas)!)).toEqual({
          name: ToolName,
          description: tool.description,
          parameters: tool.inputSchema,
        })
        expect(check('call_mcp_tool', { ServerName: 'bridge', ToolName, Arguments: {} }), ToolName).toBe('auto_approve')
      }
      chat.registeredTools = []
      expect(check('read_file', { Path: path.join(schemas, 'ext_0.json') })).toBe('deny')
      expect(check('call_mcp_tool', { ServerName: 'bridge', ToolName: 'ext_0', Arguments: {} })).toBe('deny')
    } finally {
      fs.rmSync(schemas, { recursive: true, force: true })
    }
  })

  it('explains denied delegation without echoing private tool arguments', () => {
    const call = { name: 'invoke_subagent', args: { TypeName: 'private-role', Prompt: 'private-prompt' } }
    const result = gate(call)
    expect(result.decision).toBe('deny')
    expect(result.reason).toContain('configured subagent')
    expect(result.reason).toContain('TypeName')
    expect(result.reason).not.toContain('private')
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
    expect(mcp('NotebookEdit', 'plan').decision).toBe('deny')
    expect(mcp('LspHover', 'plan').decision).toBe('auto_approve')
    expect(mcp('Write', 'plan')).toEqual({ decision: 'deny', reason: 'plan refusal', planRefused: true })
    expect(gate({ name: 'mcp_bridge_ext_0', args: {} }, 'plan').decision).toBe('deny')
    expect(mcp('Read', 'plan').decision).toBe('auto_approve')
  })
})
