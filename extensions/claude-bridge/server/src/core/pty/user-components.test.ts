import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({ root: '', generation: Date.now() }))
vi.mock('./user-config-snapshot', () => ({
  userConfigSnapshot: () => ({
    user: path.join(fixture.root, 'user'),
    project: path.join(fixture.root, 'project'),
    pluginRoot: path.join(fixture.root, 'plugins'),
  }),
}))

import { componentInvocation, expandComponentCommand, listComponentSkills, readComponent } from './user-components'
import { withContextBlock, withLeadingContextBlock, withoutContextBlocks } from '../engine/handoff'
import { portableTurns } from '../conversation/portable-turns'

function expansionBlock(delivered: string): string {
  const marker = /^<!-- bridge-context hmac=[a-f0-9]{64} length=(\d+) -->\n/.exec(delivered)!
  return delivered.slice(marker[0].length, marker[0].length + Number(marker[1]))
}
import { submitTextToSession } from './session-io'
import { sendMcpCall, handleMcpResponse, handleMcpDenied, pendingMcpCalls } from './session-mcp-call'
import { engineDescriptor } from '../engine/engines'
import type { PtySession } from '../types/pty'
import {
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  COMPONENT_MAX_FILE_BYTES,
} from '@kamin/bridge-contracts/component-limits'

function put(file: string, text: string) {
  const target = path.join(fixture.root, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
  // Advance the publication version as an atomic root replacement would.
  const publication = path.join(fixture.root, file.split('/')[0]!)
  const stamp = new Date(++fixture.generation)
  fs.utimesSync(publication, stamp, stamp)
}
function session(engine: 'claude' | 'codex' | 'antigravity' = 'codex'): PtySession {
  return {
    id: 'components',
    state: 'running',
    engine,
    bearerHash: 'owner',
    cwd: '/project',
    host: { tools: ['Read'], platform: 'linux', place: 'test' },
    ws: { readyState: 3 },
    agentInput: { submit: vi.fn() },
    mcpCallCount: 0,
    inputCount: 0,
    lastActivityAt: new Date(),
  } as unknown as PtySession
}
async function discover(active: PtySession) {
  const pending = sendMcpCall(active, 'ListWorkspaceSkills', {}, undefined, 'discover-components')
  handleMcpResponse('discover-components', { content: [] })
  return (await pending) as any
}

beforeEach(() => {
  fixture.root = testDirectorySync(path.join(os.tmpdir(), 'bridge-components-'))
  put('plugins/pkg/.claude-plugin/plugin.json', '{"name":"pkg"}')
})
afterEach(() => {
  for (const id of pendingMcpCalls.keys()) handleMcpDenied(id, 'test cleanup')
  vi.restoreAllMocks()
  fs.rmSync(fixture.root, { recursive: true, force: true })
})

describe.each(['claude', 'codex', 'antigravity'] as const)('%s component contract', (engine) => {
  it.each(['user', 'project', 'plugins/pkg'])('retains all invocation input for every %s template', (source) => {
    const tail =
      'FIRST SECOND\n\n```json editor-context\n{"textInSelectedRange":"SELECTED_MARKER"}\n```\n/client/image.png'
    for (const template of ['BODY', 'BODY $1', 'BODY $ARGUMENTS', 'BODY {{args}}']) {
      put(`${source}/commands/audit.md`, template)
      const active = session(engine)
      const invocation = `/${source.startsWith('plugins') ? 'pkg:' : ''}audit ${tail}`
      submitTextToSession(active, invocation)
      const sent = vi.mocked(active.agentInput!.submit).mock.calls[0]!
      expect(sent[0]).toContain(tail)
      expect(sent[2]).toBe(invocation)
    }
  })
  it('numbers quoted positional arguments from zero, as Claude Code does', () => {
    if (engineDescriptor(engine).userComponents === 'native') return
    put('user/commands/quoted.md', '---\nargument-hint: [what]\n---\nZERO=[$0] ONE=[$1] TWO=[$2]')
    const active = session(engine)
    submitTextToSession(active, `/quoted "two words" 'x y'`)
    expect(vi.mocked(active.agentInput!.submit).mock.calls[0]![0]).toContain('ZERO=[two words] ONE=[x y] TWO=[$2]')
  })
  // Chat, replay and cross-engine history must return the original typed row.
  it('keeps the expansion out of the user message on every view of the row', () => {
    if (engineDescriptor(engine).userComponents === 'native') return
    put('user/commands/live.md', '---\nallowed-tools: Read\nmodel: sonnet\n---\nARG=[$1] ALL=[$ARGUMENTS]')
    const active = session(engine)
    const typed = '/live "two words" tail'
    submitTextToSession(active, typed, 'live-1')
    const sent = vi.mocked(active.agentInput!.submit).mock.calls[0]!
    expect(sent[0]).toContain('ARG=[tail] ALL=["two words" tail]')
    expect(sent[0]).not.toMatch(/^\s*\//)
    expect(withoutContextBlocks(sent[0])).toBe(typed)
    // With history for a joining engine in the same hidden region.
    const joined = withLeadingContextBlock(
      typed,
      withContextBlock(expansionBlock(sent[0]), '<bridge-context>\nH\n</bridge-context>'),
    )
    expect(withoutContextBlocks(joined)).toBe(typed)
    const row = { type: 'user', uuid: 'u1', message: { role: 'user', content: sent[0] } }
    expect(portableTurns([{ entry: row } as never], 'claude').map((turn) => turn.content)).toEqual([typed])
    // The unenforced settings reach the sender once as a notice, not as message text.
    expect(componentInvocation(active, typed)?.notice).toMatch(/^\/live: .*allowed-tools, model/)
    expect(withoutContextBlocks(sent[0])).not.toContain('allowed-tools')
  })
  it.each(['user', 'project', 'plugins/pkg'])('expands %s commands on the actual submission route', (source) => {
    put(`${source}/commands/nested/audit.md`, '---\ndescription: audit\n---\nMARK $ARGUMENTS / $1')
    const active = session(engine)
    const command = `/${source.startsWith('plugins') ? 'pkg:' : ''}nested/audit literal $(do-not-run)`
    submitTextToSession(active, command)
    const sent = vi.mocked(active.agentInput!.submit).mock.calls[0]!
    if (engineDescriptor(engine).userComponents === 'native') expect(sent[0]).toBe(command)
    else {
      expect(sent[0]).toContain('MARK literal $(do-not-run) / $(do-not-run)')
      expect(sent[2]).toBe(command)
      expect(sent[0]).not.toMatch(/^\s*\//)
    }
  })
  it('ordinary text neither discovers nor reads component files', () => {
    const read = vi.spyOn(fs, 'readFileSync')
    const active = session(engine)
    submitTextToSession(active, 'ordinary marker')
    expect(active.agentInput!.submit).toHaveBeenCalledWith(
      'ordinary marker',
      undefined,
      'ordinary marker',
      expect.any(Function),
    )
    expect(read).not.toHaveBeenCalled()
  })
})

it.each(['codex', 'antigravity'] as const)('%s resolves project precedence across component kinds', (engine) => {
  for (const [projectKind, userKind] of [
    ['skills', 'commands'],
    ['commands', 'skills'],
  ] as const) {
    fs.rmSync(path.join(fixture.root, 'user'), { recursive: true, force: true })
    fs.rmSync(path.join(fixture.root, 'project'), { recursive: true, force: true })
    put(`user/${userKind}/audit.md`, 'USER_BODY')
    put(`project/${projectKind}/audit.md`, 'PROJECT_BODY')
    const active = session(engine)
    submitTextToSession(active, '/audit')
    const sent = vi.mocked(active.agentInput!.submit).mock.calls[0]![0]
    expect(sent).toContain('PROJECT_BODY')
    expect(sent).not.toContain('USER_BODY')
  }
})

it.each(['user', 'project', 'plugins/pkg'])(
  'authorizes every %s component read through the actual client pipeline',
  async (source) => {
    put(`${source}/skills/demo/SKILL.md`, 'SKILL_MARKER')
    put(`${source}/skills/demo/resource.txt`, 'RESOURCE_MARKER')
    const originals = {
      'skills/demo/SKILL.md': '/client/demo/SKILL.md',
      'skills/demo/resource.txt': '/client/demo/resource.txt',
    }
    put(`${source}/.bridge-component-sources.json`, JSON.stringify(originals))
    const active = session('antigravity')
    const result = await discover(active)
    const { skills } = JSON.parse(result.content[0].text)
    expect(skills).toHaveLength(1)
    for (const resource of skills[0].resources) {
      for (const outcome of ['allow', 'deny', 'error']) {
        const id = `${source}-${resource.name}-${outcome}`
        const promise = sendMcpCall(active, 'Read', { file_path: resource.file_path }, undefined, id)
        expect(pendingMcpCalls.get(id)?.input.file_path).toBe(`/client/demo/${resource.name}`)
        if (outcome === 'deny') {
          const rejected = expect(promise).rejects.toThrow('Read denied')
          handleMcpDenied(id, 'Read denied')
          await rejected
        } else {
          handleMcpResponse(
            id,
            outcome === 'error'
              ? { isError: true, content: [{ type: 'text', text: 'client error' }] }
              : { content: [{ type: 'text', text: 'client authorized' }] },
          )
          const response = (await promise) as any
          expect(response).not.toHaveProperty('source')
          expect(response.content[0].text).toBe(
            outcome === 'error' ? 'client error' : resource.name === 'SKILL.md' ? 'SKILL_MARKER' : 'RESOURCE_MARKER',
          )
        }
        expect(pendingMcpCalls.has(id)).toBe(false)
      }
    }
  },
)

it('project replaces a user directory, and opt-out does not expose the user fallback', () => {
  put('user/skills/demo/SKILL.md', 'USER')
  put('project/skills/demo/SKILL.md', '---\ndisable-model-invocation: true\n---\nPROJECT')
  expect(listComponentSkills(session()).skills).toEqual([])
  expect(expandComponentCommand(session(), '/demo')).toContain('PROJECT')
})

it('a model-only skill is discoverable but cannot be explicitly invoked', () => {
  put('user/skills/demo/SKILL.md', '---\nuser-invocable: false\n---\nMODEL_ONLY')
  const active = session()
  expect(listComponentSkills(active).skills).toHaveLength(1)
  // As in Claude, it is not a user command: the text is delivered as typed.
  expect(expandComponentCommand(active, '/demo')).toBeUndefined()
})

it.each(['codex', 'antigravity'] as const)('%s discovers and reads the same synchronized skills', async (engine) => {
  put('user/skills/demo/SKILL.md', 'SKILL_MARKER')
  put('user/.bridge-component-sources.json', JSON.stringify({ 'skills/demo/SKILL.md': '/client/demo/SKILL.md' }))
  const active = session(engine)
  const catalog = await discover(active)
  const { skills } = JSON.parse(catalog.content[0].text)
  const promise = sendMcpCall(active, 'Read', { file_path: skills[0].file_path }, undefined, 'read-skill')
  handleMcpResponse('read-skill', { content: [{ type: 'text', text: 'allowed' }] })
  expect(((await promise) as any).content[0].text).toBe('SKILL_MARKER')
})

it('retains immutable, session-scoped resources and rejects foreign/traversal URIs', () => {
  put('user/skills/demo/SKILL.md', 'ORIGINAL')
  const active = session()
  const uri = listComponentSkills(active).skills[0]!.file_path
  put('user/skills/demo/SKILL.md', 'CHANGED')
  expect(readComponent(active, uri, {}).content[0]!.text).toContain('ORIGINAL')
  expect(() => readComponent(session(), uri, {})).toThrow(/expired|session/i)
  expect(() => readComponent(active, `${uri}/../secret`, {})).toThrow(/unknown|invalid/i)
  const read = vi.spyOn(fs, 'readFileSync')
  listComponentSkills(active)
  read.mockClear()
  for (let i = 0; i < 8; i++) listComponentSkills(active)
  expect(read).not.toHaveBeenCalled()
  for (let i = 0; i < 8; i++) {
    put('user/skills/demo/SKILL.md', `VERSION ${i}`)
    listComponentSkills(active)
  }
  expect(readComponent(active, uri, {}).content[0]!.text).toContain('ORIGINAL')
})

it.each(['disable-model-invocation', 'disableModelInvocation'])(
  'normalizes BOM, quoted boolean and %s metadata',
  (key) => {
    put('user/skills/disabled/skill.md', `\uFEFF---\n${key}: "true"\n---\nDISABLED`)
    put('user/skills/valid/skill.md', 'VALID')
    expect(listComponentSkills(session()).skills.map((skill) => skill.name)).toEqual(['valid'])
  },
)

it('recovers malformed metadata per field and isolates invalid/ambiguous plugins', () => {
  put('user/skills/broken/SKILL.md', '---\ndescription: value: broken\ndisable-model-invocation: true\n---\nBROKEN')
  put('user/skills/valid/skill.md', 'VALID')
  put('plugins/invalid/.claude-plugin/plugin.json', '{broken')
  put('plugins/duplicate/.claude-plugin/plugin.json', '{"name":"pkg"}')
  put('plugins/pkg/skills/demo/SKILL.md', 'AMBIGUOUS')
  expect(listComponentSkills(session()).skills.map((skill) => skill.name)).toEqual(['valid'])
})

it('namespaces plugins and gives project commands precedence', () => {
  put('user/commands/audit.md', 'USER')
  put('project/commands/audit.md', 'PROJECT')
  put('plugins/pkg/commands/audit.md', 'PLUGIN')
  const active = session()
  expect(expandComponentCommand(active, '/audit')).toContain('PROJECT')
  expect(expandComponentCommand(active, '/pkg:audit')).toContain('PLUGIN')
  expect(expandComponentCommand(active, '/model')).toBeUndefined()
})

it('discovers only after the publishing client has acknowledged a fresh snapshot', async () => {
  put('user/skills/old/SKILL.md', 'OLD')
  const active = session()
  const pending = sendMcpCall(active, 'ListWorkspaceSkills', {}, undefined, 'refresh-catalog')
  fs.rmSync(path.join(fixture.root, 'user/skills/old'), { recursive: true })
  put('user/skills/new/SKILL.md', 'NEW')
  handleMcpResponse('refresh-catalog', { content: [] })
  expect(JSON.parse(((await pending) as any).content[0].text).skills.map((s: any) => s.name)).toEqual(['new'])
})

// A2n/A3n: diagnose and skip a broken resource; other components remain usable.
const BROKEN: Record<string, () => void> = {
  'symbolic link': () => {
    fs.mkdirSync(path.join(fixture.root, 'outside'), { recursive: true })
    fs.writeFileSync(path.join(fixture.root, 'outside/SKILL.md'), 'OUTSIDE')
    fs.mkdirSync(path.join(fixture.root, 'user/skills'), { recursive: true })
    fs.symlinkSync(path.join(fixture.root, 'outside'), path.join(fixture.root, 'user/skills/bad'), 'junction')
  },
  'oversized entrypoint': () => put('user/skills/bad/SKILL.md', 'x'.repeat(COMPONENT_MAX_FILE_BYTES + 1)),
  'binary entrypoint': () => put('user/skills/bad/SKILL.md', 'BAD\0'),
  'too many files': () => {
    put('user/skills/bad/SKILL.md', 'BAD')
    const directory = path.join(fixture.root, 'user/skills/bad')
    const readdir = fs.readdirSync.bind(fs)
    const realpath = fs.realpathSync.bind(fs)
    vi.spyOn(fs, 'readdirSync').mockImplementation(((file: fs.PathLike, options: unknown) =>
      String(file) === directory
        ? [
            ...readdir(file, options as any),
            ...Array.from({ length: COMPONENT_MAX_ENTRIES }, (_, i) => ({
              name: `f${i}.txt`,
              isFile: () => true,
              isDirectory: () => false,
              isSymbolicLink: () => false,
            })),
          ]
        : readdir(file, options as any)) as typeof fs.readdirSync)
    vi.spyOn(fs, 'realpathSync').mockImplementation(((file: fs.PathLike, options: unknown) =>
      path.dirname(String(file)) === directory && path.basename(String(file)) !== 'SKILL.md'
        ? String(file)
        : realpath(file, options as any)) as typeof fs.realpathSync)
  },
  'too much text': () => {
    put('user/skills/bad/SKILL.md', 'BAD')
    const chunk = 'y'.repeat(COMPONENT_MAX_FILE_BYTES - 16)
    for (let i = 0; i * chunk.length <= COMPONENT_MAX_BYTES; i++) put(`user/skills/bad/d${i}.txt`, chunk)
  },
  'broken provenance': () => put('user/.bridge-component-sources.json', '{broken'),
}
it.each(Object.keys(BROKEN))(
  '%s skips only that component and delivers everything else',
  (broken) => {
    put('user/commands/good.md', 'GOOD_COMMAND $ARGUMENTS')
    put('project/skills/proj/SKILL.md', 'PROJECT_SKILL')
    put('plugins/pkg/commands/plug.md', 'PLUGIN_COMMAND')
    put('user/skills/valid/SKILL.md', 'VALID')
    BROKEN[broken]!()
    const active = session('codex')
    const listed = listComponentSkills(active)
    expect(listed.skills.map((skill) => skill.name).sort()).toEqual(['proj', 'valid'])
    expect(listed.incomplete.length).toBeGreaterThanOrEqual(1)
    for (const [command, marker] of <Array<[string, string]>>[
      ['/good x', 'GOOD_COMMAND x'],
      ['/proj', 'PROJECT_SKILL'],
      ['/pkg:plug', 'PLUGIN_COMMAND'],
      ['/valid', 'VALID'],
    ])
      expect(expandComponentCommand(active, command)).toContain(marker)
    submitTextToSession(active, '/etc/hosts what is this?')
    expect(vi.mocked(active.agentInput!.submit).mock.calls.at(-1)![0]).toBe('/etc/hosts what is this?')
  },
  60_000,
)

it('a catalog that cannot be captured never refuses a message', () => {
  put('user/commands/good.md', 'GOOD')
  const active = session('codex')
  vi.spyOn(fs, 'existsSync').mockImplementation(() => {
    throw new Error('synthetic catalog failure')
  })
  submitTextToSession(active, '/good now')
  expect(active.agentInput!.submit).toHaveBeenCalledWith('/good now', undefined, '/good now', expect.any(Function))
  expect(listComponentSkills(active).skills).toEqual([])
})

// Class (A4n): hidden files, hidden folders and key material are never catalog resources.
it('never exposes hidden files or key material as skill resources', () => {
  put('user/skills/s/SKILL.md', 'S')
  for (const file of ['.env', '.git/config', 'sub/.cache/x.md', 'id_rsa', 'cert.pem', 'ref.md', 'sub/ok.md'])
    put(`user/skills/s/${file}`, 'DATA')
  // A template SKILL.md inside a skill is that skill's resource, not another skill (B5n).
  put('user/skills/s/templates/SKILL.md', 'TEMPLATE')
  const skills = listComponentSkills(session('codex')).skills
  expect(skills.map((skill) => skill.name)).toEqual(['s'])
  expect(skills[0]!.resources.map((resource) => resource.name).sort()).toEqual(
    ['SKILL.md', 'ref.md', 'sub/ok.md', 'templates/SKILL.md'].sort(),
  )
})

// A5n/A9: unsupported settings or damaged headers add a note; menu and executor agree.
const SETTINGS = [
  'allowed-tools: Bash(git:*)',
  'model: opus',
  'tools: Read',
  'disallowed-tools: Write',
  'hooks: {}',
  'context: fork',
  'agent: reviewer',
  'paths: src/**',
  'shell: bash',
  'effort: high',
  'description: value: broken',
]
describe.each(['codex', 'antigravity'] as const)('%s runs commands whatever their settings', (engine) => {
  it.each(SETTINGS)('%s', (setting) => {
    put('user/commands/audit.md', `---\n${setting}\n---\nAUDIT_BODY $ARGUMENTS`)
    // Not named like an engine command: those win (/review is ChatGPT's own or Bridge's prompt).
    put('user/skills/triage/SKILL.md', `---\n${setting}\n---\nREVIEW_BODY`)
    const active = session(engine)
    submitTextToSession(active, '/audit now')
    const sent = vi.mocked(active.agentInput!.submit).mock.calls.at(-1)!
    expect(sent[0]).toContain('AUDIT_BODY now')
    expect(sent[2]).toBe('/audit now')
    expect(listComponentSkills(active).skills.map((skill) => skill.name)).toEqual(['triage'])
    expect(expandComponentCommand(active, '/triage')).toContain('REVIEW_BODY')
  })
  it('damaged header and executable substitution', () => {
    put('user/commands/broken.md', '---\nnot yaml at all\nBROKEN_BODY')
    put('user/commands/exec.md', 'EXEC_BODY !`danger`')
    const active = session(engine)
    expect(expandComponentCommand(active, '/broken')).toContain('BROKEN_BODY')
    expect(expandComponentCommand(active, '/exec')).toMatch(/EXEC_BODY[\s\S]*not applied: executable substitution/)
  })
})

// A2: the published SKILL.md note and the session instruction give one rule for sibling files.
it('instructs listed resources through their returned path and other siblings through the client path', async () => {
  const { sessionInstructions } = await import('./session-instructions')
  const text = sessionInstructions(
    { cwd: '/project', host: { tools: ['Read'], platform: 'linux', place: 'test' } } as never,
    'codex',
  )
  expect(text).toContain('bridge-component://')
  expect(text).toContain('absolute client path from the Bridge sync note')
  expect(text).not.toMatch(/convert them to client paths/)
})

// A3: the executor names a nested plugin skill without `name` as the menu does.
it('names nested skills by their own folder, like the menu', () => {
  put('plugins/pkg/skills/group/audit/SKILL.md', 'NESTED_SKILL')
  put('user/skills/plain/SKILL.md', 'PLAIN')
  const active = session('codex')
  expect(
    listComponentSkills(active)
      .skills.map((skill) => skill.name)
      .sort(),
  ).toEqual(['pkg:audit', 'plain'])
  expect(expandComponentCommand(active, '/pkg:audit')).toContain('NESTED_SKILL')
})
