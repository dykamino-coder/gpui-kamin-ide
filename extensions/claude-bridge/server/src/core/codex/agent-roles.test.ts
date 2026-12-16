import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { codexAgentRoles, ROLE_DIR } from './agent-roles'

// The user's agents reach ChatGPT as codex agent roles: the same list Claude
// reads from its synced agents folder and Antigravity gets converted, with the
// same precedence and names.

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('../sync/storage', () => ({
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))

afterEach(() => {
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
  state.root = ''
})

function fixture() {
  state.root = testDirectorySync(path.join(os.tmpdir(), 'codex-roles-'))
  const write = (relative: string, content: string) => {
    const file = path.join(state.root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
  const session = { bearerHash: 'alice', cwd: '/workspace', settingsDir: path.join(state.root, 'session') }
  return { write, session }
}

it("declares the user's, the project's and the plugins' agents as roles with their instructions", () => {
  const { write, session } = fixture()
  write(
    'alice/user/agents/reviewer.md',
    '---\nname: reviewer\ndescription: Reviews code\n---\nReview with mcp__user-tools__Read only.\n',
  )
  write('alice/user/agents/writer.md', '---\nname: writer\ndescription: User writer\n---\nUser text.\n')
  write('alice/project/agents/writer.md', '---\nname: writer\ndescription: Project writer\n---\nProject text.\n')
  write('alice/project/plugins.json', '{}')
  write('alice/project/plugins/kit/.claude-plugin/plugin.json', '{"name":"kit"}')
  write('alice/project/plugins/kit/agents/helper.md', '# Helps with chores\nDo chores.\n')

  const config = codexAgentRoles(session) as { agents: Record<string, { description: string; config_file: string }> }

  expect(Object.keys(config.agents).sort()).toEqual(['kit:helper', 'reviewer', 'writer'])
  expect(config.agents.writer!.description).toBe('Project writer')
  expect(config.agents['kit:helper']!.description).toBe('Helps with chores')
  const reviewer = fs.readFileSync(config.agents.reviewer!.config_file, 'utf8')
  expect(reviewer).toContain('name = "reviewer"')
  expect(reviewer).toContain('developer_instructions = "Review with mcp__bridge__Read only."')
  expect(fs.readFileSync(config.agents.writer!.config_file, 'utf8')).toContain('Project text.')
  for (const role of Object.values(config.agents))
    expect(path.dirname(role.config_file)).toBe(path.join(session.settingsDir, ROLE_DIR))
})

it('a removed agent leaves no role; a malformed one is reported and the others stay', () => {
  const { write, session } = fixture()
  write('alice/user/agents/a.md', '---\nname: a\ndescription: A\n---\nA.\n')
  write('alice/user/agents/b.md', '---\nname: b\ndescription: B\n---\nB.\n')
  codexAgentRoles(session)
  fs.rmSync(path.join(state.root, 'alice/user/agents/b.md'))
  write('alice/user/agents/c.md', '---\nname: a\ndescription: Same name\n---\nC.\n')
  // The `[agents]` table holds codex's own settings beside the roles.
  write('alice/user/agents/d.md', '---\nname: enabled\ndescription: Not a setting\n---\nD.\n')
  const rejected: string[] = []
  const config = codexAgentRoles(session, (file) => rejected.push(path.basename(file))) as {
    agents: Record<string, unknown>
  }
  expect(Object.keys(config.agents)).toEqual(['a'])
  expect(rejected.sort()).toEqual(['c.md', 'd.md'])
  expect(fs.readdirSync(path.join(session.settingsDir, ROLE_DIR))).toHaveLength(1)
})

it('a session without agents or without an owner declares no roles', () => {
  const { session } = fixture()
  expect(codexAgentRoles(session)).toEqual({})
  expect(codexAgentRoles({ ...session, bearerHash: undefined })).toEqual({})
})
