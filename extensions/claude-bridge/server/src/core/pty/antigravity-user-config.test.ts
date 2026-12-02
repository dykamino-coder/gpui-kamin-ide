import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { antigravityDriver } from './antigravity-launch'
import { configuredAntigravityAgentTool, prepareAntigravityUserConfiguration } from './antigravity-user-config'
import { antigravityUserHooks } from '../hooks/antigravity-hooks'
import type { PtySession } from './types'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))

afterEach(() => {
  vi.restoreAllMocks()
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
})

describe('Antigravity user configuration capability', () => {
  function fixture() {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-'))
    const write = (relative: string, content: string) => {
      const file = path.join(state.root, relative)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }
    const session = {
      id: `config-${state.root}`,
      settingsDir: path.join(state.root, 'session'),
      bearerHash: 'alice',
      cwd: '/workspace',
      registeredTools: [],
      mcpEndpoint: { id: 'endpoint', token: 'test' },
    } as unknown as PtySession
    return { write, session }
  }

  it.each([undefined, '*'])(
    'resolves inherited tools at publication while retaining accepted agent sources: %s',
    (tools) => {
      const { write, session } = fixture()
      write('alice/user/agents/reviewer.md', `---\nname: reviewer\n${tools ? 'tools: "*"\n' : ''}---\nACCEPTED_AGENT`)
      const prepared = prepareAntigravityUserConfiguration(session)
      write('alice/user/agents/reviewer.md', '---\nname: reviewer\ntools: Read\n---\nUNACCEPTED_AGENT')
      session.registeredTools = [
        { name: 'LateTool', description: 'Registered while busy', inputSchema: { type: 'object' } },
      ] as never
      prepared.activate()
      expect(prepared.apply()).toBe(true)
      const published = fs.readFileSync(path.join(session.settingsDir, '.agents/agents/reviewer.md'), 'utf8')
      expect(published).toContain('LateTool')
      expect(published).toContain('ACCEPTED_AGENT')
      expect(published).not.toContain('UNACCEPTED_AGENT')
      // Retrying before the reload reached Enter must remain possible.
      expect(prepared.apply()).toBe(true)
      prepared.dispose()
    },
  )

  it('retains reload debt across replacement snapshots until Enter acknowledges publication', () => {
    const { write, session } = fixture()
    session.state = 'running'
    write('alice/user/skills/retry/SKILL.md', 'ACCEPTED_RELOAD')
    const first = prepareAntigravityUserConfiguration(session)
    first.activate()
    expect(first.apply()).toBe(true)
    first.dispose()
    const retry = prepareAntigravityUserConfiguration(session)
    retry.activate()
    expect(retry.apply()).toBe(true)
    retry.submitted?.()
    retry.dispose()
    const acknowledged = prepareAntigravityUserConfiguration(session)
    acknowledged.activate()
    expect(acknowledged.apply()).toBe(false)
    acknowledged.dispose()
  })

  it('keeps actual tools closed after a publication error until the accepted configuration recovers', async () => {
    const { write, session } = fixture()
    antigravityDriver.userConfiguration?.refresh(session)
    write(
      'alice/user/settings.json',
      JSON.stringify({
        hooks: { PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'deny-read' }] }] },
      }),
    )
    const prepared = prepareAntigravityUserConfiguration(session)
    prepared.activate()
    const writeFile = fs.writeFileSync
    const failure = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file).endsWith('.bridge-config-revision')) throw new Error('publication unavailable')
      return writeFile(file, ...args)
    })
    expect(() => prepared.apply()).toThrow('publication unavailable')
    prepared.dispose()
    const native = {
      conversationId: 'parent',
      toolCall: { id: 'failed-publication-read', name: 'mcp_bridge_Read', args: { file_path: '/workspace/secret' } },
    }
    expect(await antigravityUserHooks(session, 'PreToolUse', native)).toMatchObject({ decision: 'deny' })
    expect(await antigravityUserHooks(session, 'PostToolUse', native)).toHaveProperty('overwriteResult')
    failure.mockRestore()
    // A successful, current replacement is the only operation that reopens tools.
    write('alice/user/settings.json', '{}')
    antigravityDriver.userConfiguration?.refresh(session)
    expect(
      await antigravityUserHooks(session, 'PreToolUse', {
        ...native,
        toolCall: { ...native.toolCall, id: 'recovered-read' },
      }),
    ).not.toHaveProperty('decision', 'deny')
  })

  it('materializes an exact session snapshot with project precedence and converted commands and agents', async () => {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-config-'))
    const write = (rel: string, text: string) => {
      const file = path.join(state.root, rel)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
    }
    write('alice/user/skills/review/SKILL.md', 'Review the user request.')
    write('alice/project/skills/review/SKILL.md', '---\nname: review\ndescription: Project review\n---\nProject wins.')
    write(
      'alice/user/skills/internal/SKILL.md',
      '---\nname: internal\ndescription: Internal helper\nuser-invocable: false\n---\nUse mcp__user-tools__Read.',
    )
    write('alice/user/commands/team/check.md', '---\ndescription: Check changes\n---\nCheck $ARGUMENTS and $1.')
    write(
      'alice/user/agents/reviewer.md',
      '---\nname: reviewer\ndescription: Review changes\ntools: Read, Grep\n---\nReview carefully.',
    )
    write('alice/project/rules/style.md', '---\npaths:\n  - "src/**"\n---\nSTYLE_SENTINEL')
    const dir = path.join(state.root, 'session')
    const capability = antigravityDriver.userConfiguration
    await capability?.refresh({
      settingsDir: dir,
      bearerHash: 'alice',
      cwd: '/workspace',
      mcpEndpoint: { id: 'endpoint', token: 'secret' },
    } as never)
    expect(fs.readFileSync(path.join(dir, '.agents/skills/review/SKILL.md'), 'utf8')).toContain('Project wins.')
    const internal = fs.readFileSync(path.join(dir, '.agents/skills/internal/SKILL.md'), 'utf8')
    expect(internal).toContain('disable-slash-command: true')
    expect(internal).toContain('mcp_bridge_Read')
    expect(fs.readFileSync(path.join(dir, '.agents/skills/team-check/SKILL.md'), 'utf8')).toContain('$ARGUMENTS')
    const agent = fs.readFileSync(path.join(dir, '.agents/agents/reviewer.md'), 'utf8')
    expect(agent).toContain('subagent: true')
    expect(agent).toContain('enabledTools:')
    expect(agent).toContain('  - Read')
    expect(agent).toContain('inheritMcp: false')
    expect(configuredAntigravityAgentTool(dir, { name: 'invoke_subagent', args: { TypeName: 'reviewer' } })).toBe(true)
    expect(configuredAntigravityAgentTool(dir, { name: 'invoke_subagent', args: { TypeName: 'unknown' } })).toBe(false)
    expect(configuredAntigravityAgentTool(dir, { name: 'run_command', args: { CommandLine: 'ls' } })).toBe(false)
    const rule = fs.readFileSync(path.join(dir, '.agents/rules/style.md'), 'utf8')
    expect(rule).toContain('trigger: glob')
    expect(rule).toContain('/workspace/src/**')
    expect(capability?.reloadSkillsCommand).toBe('/skills reload')
    fs.rmSync(path.join(state.root, 'alice/project/skills'), { recursive: true })
    fs.rmSync(path.join(state.root, 'alice/user/commands'), { recursive: true })
    await capability?.refresh({
      settingsDir: dir,
      bearerHash: 'alice',
      cwd: '/workspace',
      mcpEndpoint: { id: 'endpoint', token: 'secret' },
    } as never)
    expect(fs.readFileSync(path.join(dir, '.agents/skills/review/SKILL.md'), 'utf8')).toContain(
      'Review the user request.',
    )
    expect(fs.existsSync(path.join(dir, '.agents/skills/team-check'))).toBe(false)
    const other = path.join(state.root, 'other-session')
    await capability?.refresh({ settingsDir: other, bearerHash: 'bob', cwd: '/workspace' } as never)
    expect(fs.existsSync(path.join(other, '.agents/skills/review'))).toBe(false)
  })
})
