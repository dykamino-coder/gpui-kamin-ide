import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { antigravityAgentReport } from './antigravity-agent'
import { prepareAntigravityUserConfiguration } from './antigravity-user-config'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import { CLAUDE_AGENT_FIELDS } from '../codex/agent-roles'
import type { PtySession } from '../types/pty'

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))
afterEach(() => {
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
  state.root = ''
})

/** The subagent file Antigravity is given for this frontmatter, and what the chat was told. */
function converted(frontmatter: string) {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-agent-'))
  const agents = path.join(state.root, 'alice/user/agents')
  fs.mkdirSync(agents, { recursive: true })
  fs.writeFileSync(path.join(agents, 'reviewer.md'), `---\nname: reviewer\n${frontmatter}\n---\nReview`)
  const session = {
    id: `agent-${state.root}`,
    settingsDir: path.join(state.root, 'session'),
    bearerHash: 'alice',
    cwd: '/workspace',
    registeredTools: ['Read', 'Write', 'Bash'].map((name) => ({ name, description: name, inputSchema: {} })),
    mcpEndpoint: { id: 'endpoint', token: 'test' },
  } as unknown as PtySession
  const prepared = prepareAntigravityUserConfiguration(session)
  prepared.activate()
  prepared.apply()
  const file = path.join(session.settingsDir, '.agents/agents/reviewer.md')
  const native = fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8').split('---')[1]!) : undefined
  prepared.dispose()
  const notices = hookNoticeEntries(session.id)
    .map((entry) => entry.content)
    .join('\n')
  clearHookNotices(session.id)
  return {
    native,
    tools: native?.mcpServers.flatMap((server: { enabledTools: string[] }) => server.enabledTools),
    notices,
  }
}

it('reports every field the converted subagent goes without', () => {
  const { native } = converted(CLAUDE_AGENT_FIELDS.map((key) => `${key}: set`).join('\n'))
  expect(CLAUDE_AGENT_FIELDS.filter((key) => key !== 'mcpServers' && key in native)).toEqual([])
  const report = antigravityAgentReport(Object.fromEntries(CLAUDE_AGENT_FIELDS.map((key) => [key, 'set'])))
  expect(report.notCarried.map((line) => line.split(' ')[0])).toEqual(CLAUDE_AGENT_FIELDS)
  expect(report.notCarried).toContain('model (Bridge does not pass it to an Antigravity subagent)')
  expect(antigravityAgentReport({ name: 'a', description: 'b', tools: '*', model: 'inherit' })).toEqual({
    notCarried: [],
  })
})

it.each([
  ['disallowedTools: Bash(git push *), Write', { deny: ['Bash', 'Write'] }],
  ['tools: Read, mcp__user-tools__Bash(git add *, git rm *)', { allow: ['Read', 'Bash'], deny: [] }],
  ['disallowedTools: Bash(git, Write', { deny: ['Bash', 'Write'] }],
  ['tools: Read Write\ndisallowedTools: [Write]', { allow: ['Read', 'Write'], deny: ['Write'] }],
])('gives the subagent exactly the reported limit: %s', (frontmatter, limit) => {
  const { tools } = converted(frontmatter)
  expect(antigravityAgentReport(parse(frontmatter)).limit).toEqual(limit)
  for (const name of limit.deny) expect(tools).not.toContain(name)
  if ('allow' in limit) expect(tools).toEqual(limit.allow!.filter((name) => !limit.deny.includes(name)))
  else expect(tools).toContain('Read')
})

it('does not offer an agent whose tool limit cannot be read, and says why', () => {
  const { native, notices } = converted('tools: 7')
  expect(native).toBeUndefined()
  expect(notices).toContain('tools must be a comma-separated string or a list of tool names')
})
