import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { antigravityDriver } from './antigravity-launch'
import { configuredAntigravityAgentTool } from './antigravity-user-config'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))

afterEach(() => {
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
})

describe('Antigravity user configuration capability', () => {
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
