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

import { expandComponentCommand, listComponentSkills, readComponent, COMPONENT_URI } from './user-components'
import { submitTextToSession } from './session-io'
import { sendMcpCall, handleMcpResponse, handleMcpDenied, pendingMcpCalls } from './session-mcp-call'
import { engineDescriptor } from '../engine/engines'
import type { PtySession } from './types'

function put(file: string, text: string) {
  const target = path.join(fixture.root, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
  // Production sync atomically replaces a publication root; model that version
  // boundary without replacing the test fixture's child paths.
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
  fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-components-'))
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
  it.each(['user', 'project', 'plugins/pkg'])('expands %s commands on the actual submission route', (source) => {
    put(`${source}/commands/nested/audit.md`, '---\ndescription: audit\n---\nMARK $ARGUMENTS / $1')
    const active = session(engine)
    const command = `/${source.startsWith('plugins') ? 'pkg:' : ''}nested/audit literal $(do-not-run)`
    submitTextToSession(active, command)
    const sent = vi.mocked(active.agentInput!.submit).mock.calls[0]!
    if (engineDescriptor(engine).userComponents === 'native') expect(sent[0]).toBe(command)
    else {
      expect(sent[0]).toContain('MARK literal $(do-not-run) / literal')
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
  expect(() => expandComponentCommand(active, '/demo')).toThrow(/user invocation disabled/)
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

it('fails closed for symbolic links and oversized resources, isolating ambiguous names', () => {
  put('outside.txt', 'OUTSIDE')
  fs.mkdirSync(path.join(fixture.root, 'user/skills'), { recursive: true })
  fs.mkdirSync(path.join(fixture.root, 'outside'))
  fs.symlinkSync(path.join(fixture.root, 'outside'), path.join(fixture.root, 'user/skills/demo'), 'junction')
  expect(() => listComponentSkills(session())).toThrow(/Symbolic/)
  fs.rmSync(path.join(fixture.root, 'user/skills/demo'))
  put('user/skills/demo/SKILL.md', 'x'.repeat(1024 * 1024 + 1))
  expect(() => listComponentSkills(session())).toThrow(/byte limit/)
  put('user/skills/demo/SKILL.md', '---\nname: duplicate\n---\nONE')
  put('user/skills/other/SKILL.md', '---\nname: duplicate\n---\nTWO')
  put('user/skills/valid/SKILL.md', 'VALID')
  expect(listComponentSkills(session()).skills.map((skill) => skill.name)).toEqual(['valid'])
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

it('rejects execution metadata without delivering slash text to the model', () => {
  put('user/commands/audit.md', '---\nallowed-tools: Bash\n---\n!`danger`')
  const active = session()
  submitTextToSession(active, '/audit')
  expect(active.agentInput!.submit).not.toHaveBeenCalled()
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
