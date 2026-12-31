import { flushStateWrites } from '../../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'

const world = vi.hoisted(() => ({ root: '', answers: [] as Array<string | undefined>, asked: [] as string[], closed: [] as string[] }))
type State = { status: string; tools: string[]; toolSchemas: Map<string, unknown>; config: { args?: string[] } }
vi.mock('../bridge-state', () => ({ bridgeStatePath: (file: string) => path.join(world.root, 'state', file) }))
vi.mock('./oauth-store', () => ({ migrateLegacyStore: () => 0, deleteTokens: vi.fn(), loadTokens: () => null }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))
vi.mock('../notifications/toast-window', () => ({
  showOwnedNotice: vi.fn(async (_owner: string, _severity: string, text: string) => { world.asked.push(text); return world.answers.shift() }),
  closeOwnedNotices: (owner: string) => { world.closed.push(owner) },
}))
// A started server has one tool, named by its last argument.
vi.mock('./transports/stdio', () => ({
  connectStdio: vi.fn(async (ctx: { servers: Map<string, State> }, id: string) => {
    const state = ctx.servers.get(id)!
    const name = state.config.args!.at(-1)!
    state.status = 'connected'
    state.tools = [name]
    state.toolSchemas = new Map([[name, { name, description: name, inputSchema: { type: 'object' } }]])
  }),
  callStdioTool: vi.fn(async (_ctx: unknown, id: string) => ({ content: [{ type: 'text', text: id }] })),
  stdioWorkingDirectory: () => '/fixture',
}))

import { SessionConnectors } from '../../session-connectors'
import { TabManager } from '../tab-manager'
import { showOwnedNotice } from '../notifications/toast-window'
import { McpServerManager } from './manager'
import { SavedKeys } from './saved-keys'
import { discoverProjectScopes } from './project-scope'
import { connectStdio } from './transports/stdio'

vi.mock('./executor', () => ({ setExternalMcpManager: vi.fn() }))
vi.mock('../ws/kaminide-tab', () => ({
  ConnectionManager: class {
    constructor(private readonly config: { engine: string }) {}
    getEngine = () => this.config.engine
    getState = () => ({ status: 'authenticated' })
    getExtendedState = this.getState
    getWorkspacePermission = vi.fn()
    getPermissionSelection = vi.fn()
    setRendererMuted = vi.fn()
    sendRaw = vi.fn()
    dispose = vi.fn()
  },
}))

const at = (...parts: string[]) => path.join(world.root, ...parts)
const write = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const server = (tool: string) => ({ command: 'node', args: ['server.js', tool] })
const found = async (folder: string) => (await discoverProjectScopes([folder])).get(folder)!.map(config => ({
  name: config.name, tool: config.args?.at(-1), given: config.consent?.given,
}))
const managers: McpServerManager[] = []
async function manager(...folders: string[]): Promise<McpServerManager> {
  const made = new McpServerManager({ isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow)
  managers.push(made)
  for (const folder of folders) made.addProjectRoot(folder)
  await made.initAll()
  return made
}
const tools = (made: McpServerManager, folder?: string) => made.getExternalToolSchemas(folder).map(tool => tool.name).sort()

beforeEach(() => {
  world.root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-project-'))
  vi.spyOn(os, 'homedir').mockReturnValue(at('home'))
  write(at('repo', '.git', 'HEAD'), 'ref: refs/heads/main')
  fs.mkdirSync(at('repo', 'sub'))
})
afterEach(() => {
  for (const made of managers.splice(0)) made.dispose()
  world.answers = []
  world.asked = []
  world.closed = []
  vi.restoreAllMocks()
  vi.mocked(connectStdio).mockClear()
  fs.rmSync(world.root, { recursive: true, force: true })
})

describe('where a chat finds its connectors', () => {
  it("takes the person's own first, then each .mcp.json upwards, the nearest first", async () => {
    write(at('.mcp.json'), { mcpServers: { above: server('above') } })
    write(at('repo', '.mcp.json'), { mcpServers: { both: server('root'), mine: server('file'), root: server('root-only') } })
    write(at('repo', 'sub', '.mcp.json'), { mcpServers: { both: server('sub') } })
    write(at('home', '.kbridge', 'mcp.json'), { projects: { [at('repo').replaceAll('\\', '/')]: { mcpServers: { mine: server('own') } } } })
    expect(await found(at('repo', 'sub'))).toEqual([
      { name: 'mine', tool: 'own', given: undefined },
      { name: 'both', tool: 'sub', given: false },
      { name: 'root', tool: 'root-only', given: false },
      { name: 'above', tool: 'above', given: false },
    ])
  })

  it('finds the connectors of the main checkout from its worktree', async () => {
    write(at('tree', '.git'), `gitdir: ${at('repo', '.git', 'worktrees', 'tree')}\n`)
    write(at('home', '.kbridge', 'mcp.json'), { projects: { [at('repo')]: { mcpServers: { mine: server('own') } } } })
    expect(await found(at('tree'))).toEqual([{ name: 'mine', tool: 'own', given: undefined }])
  })

  it('takes the agreement brought from Claude Code, but a repository cannot agree for the person', async () => {
    write(at('repo', '.mcp.json'), { mcpServers: { a: server('a'), b: server('b'), c: server('c') } })
    write(at('repo', '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['a'], disabledMcpjsonServers: ['c'] })
    write(at('home', '.kbridge', 'settings.json'), { enabledMcpjsonServers: ['b'] })
    expect(await found(at('repo'))).toEqual([{ name: 'a', tool: 'a', given: false }, { name: 'b', tool: 'b', given: true }])
    write(at('home', '.kbridge', 'mcp.json'), { projects: { [at('repo')]: { hasTrustDialogAccepted: true } } })
    expect(await found(at('repo'))).toEqual([{ name: 'a', tool: 'a', given: true }, { name: 'b', tool: 'b', given: true }])
  })
})

describe('what a chat sees', () => {
  it('shows a connector of a project to its chats alone, in place of a common one with the same name', async () => {
    write(at('home', '.kbridge', 'mcp.json'), {
      mcpServers: { notes: server('common-notes'), other: server('other') },
      projects: { [at('repo')]: { mcpServers: { notes: server('own-notes') } } },
    })
    fs.mkdirSync(at('elsewhere'))
    const made = await manager(at('repo'), at('elsewhere'))
    expect(tools(made)).toEqual(['common-notes', 'other'])
    expect(tools(made, at('elsewhere'))).toEqual(['common-notes', 'other'])
    expect(tools(made, at('repo'))).toEqual(['other', 'own-notes'])
    expect(made.externalServerOf('own-notes', at('elsewhere'))).toBeUndefined()
    expect((await made.callTool('own-notes', {}, undefined, undefined, at('elsewhere'))).isError).toBe(true)
    expect((await made.callTool('own-notes', {}, undefined, undefined, at('repo'))).content[0]?.text)
      .toBe(made.externalServerOf('own-notes', at('repo')))
  })

  it('starts one process for two folders of one repository', async () => {
    write(at('home', '.kbridge', 'mcp.json'), { projects: { [at('repo')]: { mcpServers: { mine: server('own') } } } })
    const made = await manager(at('repo'), at('repo', 'sub'))
    expect(connectStdio).toHaveBeenCalledTimes(1)
    expect(tools(made, at('repo', 'sub'))).toEqual(['own'])
  })

  it('finds them for a chat opened later and stops them with its last chat', async () => {
    write(at('home', '.kbridge', 'mcp.json'), { projects: { [at('repo')]: { mcpServers: { mine: server('own') } } } })
    const made = await manager()
    expect(made.getServers()).toEqual([])
    made.addProjectRoot(at('repo'))
    await vi.waitFor(() => expect(tools(made, at('repo'))).toEqual(['own']))
    made.removeProjectRoot(at('repo'))
    await vi.waitFor(() => expect(made.getServers()).toEqual([]))
  })
})

describe('plugins of a project', () => {
  const plugin = (folder: string, tool: string) => {
    write(at(folder, '.claude-plugin', 'plugin.json'), { name: 'kit' })
    write(at(folder, '.mcp.json'), { mcpServers: { run: server(tool) } })
    return at(folder)
  }
  const installed = (...entries: unknown[]) =>
    write(at('home', '.kbridge', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'kit@shop': entries } })

  it('starts the connector of a plugin installed for the project, for its chats alone', async () => {
    installed({ scope: 'project', projectPath: at('repo'), installPath: plugin('kit-1', 'own') })
    fs.mkdirSync(at('elsewhere'))
    const made = await manager(at('repo'), at('elsewhere'))
    expect(tools(made, at('repo'))).toEqual([expect.stringContaining('own')])
    expect(tools(made)).toEqual([])
    expect(tools(made, at('elsewhere'))).toEqual([])
    expect(world.asked).toEqual([])
    made.removeProjectRoot(at('repo'))
    await vi.waitFor(() => expect(made.getServers()).toEqual([]))
  })

  it("uses the project's version of a plugin that everyone else has in another", async () => {
    installed({ scope: 'user', installPath: plugin('kit-1', 'old') }, { scope: 'local', projectPath: at('repo'), installPath: plugin('kit-2', 'new') })
    const made = await manager(at('repo'))
    expect(tools(made)).toEqual([expect.stringContaining('old')])
    expect(tools(made, at('repo'))).toEqual([expect.stringContaining('new')])
  })

  it('hides the connector of a plugin the project switched off', async () => {
    installed({ scope: 'user', installPath: plugin('kit-1', 'common') })
    write(at('repo', '.claude', 'settings.json'), { enabledPlugins: { 'kit@shop': false } })
    const made = await manager(at('repo'))
    const [name] = tools(made)
    expect(name).toContain('common')
    expect(tools(made, at('repo'))).toEqual([])
    expect((await made.callTool(name!, {}, undefined, undefined, at('repo'))).isError).toBe(true)
  })
})

describe('what comes with the repository', () => {
  beforeEach(() => write(at('repo', '.mcp.json'), { mcpServers: { shared: server('first') } }))

  it.each([false, true])('applies a saved Allow only to the same command after a scan (changed: %s)', async changed => {
    const made = await manager(at('repo'))
    const [waiting] = made.getServers()
    const save = SavedKeys.prototype.set
    vi.spyOn(SavedKeys.prototype, 'set').mockImplementationOnce(async function (this: SavedKeys, ...args) {
      if (changed) write(at('repo', '.mcp.json'), { mcpServers: { shared: server('second') } })
      await made.initAll()
      await save.apply(this, args)
    })
    await made.toggleServer(waiting!.id, true)
    expect(made.getServers()).toMatchObject([{ enabled: !changed, consent: { given: !changed } }])
    expect(tools(made, at('repo'))).toEqual(changed ? [] : ['first'])
  })

  it('offers a single approval live to every restored chat of this folder, then remembers it on restart', async () => {
    const window = { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow
    for (const restart of [false, true]) {
      const tabs = new TabManager(window)
      const connectors = new SessionConnectors(window, tabs)
      const made = connectors.manager
      try {
        const open = (engine: 'claude' | 'codex' | 'antigravity', cwd: string) => {
          const id = tabs.resumeSession({
            serverUrl: 'ws://synthetic', token: 'fixture', engine, cwd, conversationId: engine + cwd,
          }, { background: true, dormant: true })
          return tabs.getConnection(id)!.sendRaw
        }
        const readers = (['claude', 'codex', 'antigravity'] as const).map(engine => open(engine, at('repo')))
        const outside = open('codex', at('elsewhere'))
        await made.initAll()
        expect(world.asked).toHaveLength(1)
        if (!restart) {
          expect(connectStdio).not.toHaveBeenCalled()
          await made.toggleServer(made.getServers()[0]!.id, true)
        }
        expect(tools(made, at('repo'))).toEqual(['first'])
        const offer = expect.objectContaining({ type: 'mcp:register-external-tools', tools: [expect.objectContaining({ name: 'first' })] })
        await vi.waitFor(() => readers.forEach(send => expect(send).toHaveBeenCalledWith(offer)))
        expect(outside).not.toHaveBeenCalledWith(offer)
        tabs.disconnectAll()
        await vi.waitFor(() => expect(made.getServers()).toEqual([]))
      } finally {
        connectors.dispose()
      }
    }
  })

  it('ignores an answer to an old question after a rescan replaced the command', async () => {
    let answer!: (choice: string) => void
    vi.mocked(showOwnedNotice).mockImplementationOnce(() => new Promise(resolve => { answer = resolve }))
    const made = await manager(at('repo'))
    write(at('repo', '.mcp.json'), { mcpServers: { shared: server('second') } })
    await made.initAll()
    answer('Allow')
    await flushStateWrites()
    expect(made.getServers()).toMatchObject([{ enabled: false, consent: { given: false } }])
    expect(connectStdio).not.toHaveBeenCalled()
  })

  it('does not start before the person agrees, also from the Test button', async () => {
    const made = await manager(at('repo'))
    const [waiting] = made.getServers()
    expect(waiting).toMatchObject({ name: 'shared', enabled: false, consent: { given: false } })
    expect(world.asked).toEqual([expect.stringContaining('shared (node server.js first)')])
    expect(await made.testServer(waiting!.id)).toMatchObject({ ok: false, error: 'Allow this server first.' })
    made.addProjectRoot(at('repo'))
    await made.initAll()
    expect(world.asked).toHaveLength(1)
    expect(connectStdio).not.toHaveBeenCalled()
    await made.toggleServer(waiting!.id, true)
    expect(world.closed).toHaveLength(1)
    expect(tools(made, at('repo'))).toEqual(['first'])
  })

  it('starts after Allow, stays allowed after a restart, and asks again about a changed command', async () => {
    world.answers = ['Allow']
    const made = await manager(at('repo'))
    await vi.waitFor(() => expect(tools(made, at('repo'))).toEqual(['first']))
    const restarted = await manager(at('repo'))
    expect(tools(restarted, at('repo'))).toEqual(['first'])
    expect(world.asked).toHaveLength(1)
    write(at('repo', '.mcp.json'), { mcpServers: { shared: server('second') } })
    restarted.addProjectRoot(at('repo'))
    await vi.waitFor(() => expect(world.asked).toHaveLength(2))
    expect(tools(restarted, at('repo'))).toEqual([])
  })

  it("stays off after Don't allow and is not asked about again", async () => {
    world.answers = ["Don't allow"]
    await manager(at('repo'))
    await flushStateWrites()
    const restarted = await manager(at('repo'))
    expect(world.asked).toHaveLength(1)
    expect(restarted.getServers()).toMatchObject([{ enabled: false }])
    expect(connectStdio).not.toHaveBeenCalled()
  })

  it('takes the question away with the last chat of the project and asks again with the next', async () => {
    const made = await manager(at('repo'))
    made.removeProjectRoot(at('repo'))
    await vi.waitFor(() => expect(world.closed).toEqual([`mcp-consent:${at('repo')}`]))
    made.addProjectRoot(at('repo'))
    await vi.waitFor(() => expect(world.asked).toHaveLength(2))
  })

  it('does not offer Allow when the command is too long to show whole', async () => {
    write(at('repo', '.mcp.json'), { mcpServers: { shared: { command: 'node', args: ['x'.repeat(900)] } } })
    await manager(at('repo'))
    expect(world.asked).toEqual([expect.stringContaining('Review them in Customize')])
  })
})
