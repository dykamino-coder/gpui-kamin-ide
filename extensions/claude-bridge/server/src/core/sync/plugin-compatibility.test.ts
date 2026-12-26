import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

// The compatibility report reads the account's synced snapshot, without a chat:
// each plugin's skills, hooks (with the reason one will not run on an engine),
// agents (with what each engine carries) and the CLI versions.

const state = vi.hoisted(() => ({ root: '' }))
vi.mock('./storage', async (original) => ({
  ...(await original<typeof import('./storage')>()),
  getUserSyncDir: (token: string) => path.join(state.root, token, 'user'),
  getProjectSyncDir: (token: string) => path.join(state.root, token, 'project'),
}))
vi.mock('../engine/cli-status', () => ({
  engineCliStatus: async (id: string) => ({ available: true, version: `${id}-1.0`, reason: null }),
}))

const { pluginCompatibility } = await import('./plugin-compatibility')

afterEach(() => {
  if (state.root) fs.rmSync(state.root, { recursive: true, force: true })
  state.root = ''
})

function write(relative: string, content: string) {
  const file = path.join(state.root, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

it("reports each plugin's skills, hooks and agents per engine, with the reasons", async () => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-compat-'))
  write(
    'alice/user/plugins.json',
    JSON.stringify([
      {
        id: 'kit@market',
        dirName: 'kit',
        sourceRoot: '/src/kit',
        hooks: {
          PostToolUse: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'node mask.mjs' }] },
            { matcher: 'Read', hooks: [{ type: 'command', command: 'node later.mjs', async: true }] },
          ],
          Stop: [{ hooks: [{ type: 'command', command: 'node done.mjs' }] }],
          PostToolBatch: [{ hooks: [{ type: 'command', command: 'node batch.mjs' }] }],
        },
      },
    ]),
  )
  write('alice/user/plugins/kit/.claude-plugin/plugin.json', JSON.stringify({ name: 'kit', version: '2.1.0' }))
  write('alice/user/plugins/kit/skills/deploy/SKILL.md', '---\nname: deploy\n---\nDeploy.\n')
  write(
    'alice/user/plugins/kit/agents/reader.md',
    '---\nname: reader\ndescription: Reads\ntools: Read, Grep\nmaxTurns: 3\nhooks: {}\n---\nRead.\n',
  )
  write('alice/user/plugins/kit/agents/broken.md', '---\nname: broken\ndescription: B\ntools: 7\n---\nB.\n')

  write(
    'alice/user/plugins/kit/agents/committer.md',
    '---\nname: committer\ntools: Read, Bash(git add *, git rm *)\ndisallowedTools: [Write(/etc/**)]\n---\nCommit.\n',
  )

  const report = await pluginCompatibility('alice')

  expect(report.scope).toEqual({ kind: 'user' })
  expect(report.versions.engines.codex).toMatchObject({ available: true, version: 'codex-1.0' })
  expect(typeof report.versions.server).toBe('string')
  const [kit] = report.plugins
  expect(kit).toMatchObject({ id: 'kit@market', name: 'kit', version: '2.1.0', skills: ['deploy'] })

  const batch = kit!.hooks.find((hook) => hook.event === 'PostToolBatch')!
  expect(batch.summary).toBe('node batch.mjs')
  expect(batch.engines.claude).toEqual({ runs: true })
  expect(batch.engines.codex).toMatchObject({ runs: false, reason: expect.any(String) })
  expect(kit!.hooks.find((hook) => hook.event === 'PostToolUse')).toMatchObject({ matcher: 'Bash' })

  // A synced change reaches the open chats of every engine.
  const hook = (summary: string) => kit!.hooks.find((entry) => entry.summary === summary)!.engines
  expect(hook('node mask.mjs').claude).toEqual({ runs: true })
  // A background hook runs on every engine too.
  expect(hook('node later.mjs')).toEqual(hook('node done.mjs'))
  expect(hook('node done.mjs')).toEqual({
    claude: { runs: true },
    codex: { runs: true },
    antigravity: { runs: true },
  })

  const reader = kit!.agents.find((agent) => agent.name === 'kit:reader')!
  expect(reader.engines.claude).toMatchObject({
    runs: true,
    notCarried: ["hooks (Claude ignores it in a plugin's agent)"],
    limit: { allow: ['Read', 'Grep'], deny: [] },
  })
  expect(reader.engines.codex).toMatchObject({ runs: true, limit: { allow: ['Read', 'Grep'], deny: [] } })
  expect(reader.engines.codex!.notCarried.join(' ')).toContain('maxTurns (ChatGPT roles have no turn limit)')
  expect(reader.engines.antigravity).toEqual({
    runs: true,
    limit: { allow: ['Read', 'Grep'], deny: [] },
    notCarried: [
      'maxTurns (Bridge does not pass it to an Antigravity subagent)',
      'hooks (Bridge does not pass it to an Antigravity subagent)',
    ],
  })
  // Both hold whole tools, so a pattern that widens or narrows one is said.
  const committer = kit!.agents.find((agent) => agent.name === 'kit:committer')!
  for (const engine of ['codex', 'antigravity'] as const)
    expect(committer.engines[engine]).toEqual({
      runs: true,
      limit: { allow: ['Read', 'Bash'], deny: ['Write'] },
      notCarried: [
        'the pattern of Bash(git add *, git rm *) (the whole tool is allowed)',
        'the pattern of Write(/etc/**) (the whole tool is denied)',
      ],
    })
  // A limit that cannot be read is not guessed at: the agent is not offered.
  const broken = kit!.agents.find((agent) => agent.name === 'kit:broken')!
  for (const engine of ['codex', 'antigravity'] as const)
    expect(broken.engines[engine]).toMatchObject({ runs: false, reason: expect.stringContaining('tools must be') })
})

it('answers an account without plugins with an empty list', async () => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-compat-'))
  expect((await pluginCompatibility('bob')).plugins).toEqual([])
})

it("reads a project's own plugins, which replace the user's for a chat in that folder", async () => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-compat-'))
  const entry = (id: string) => JSON.stringify([{ id, dirName: id, sourceRoot: '/src', hooks: {} }])
  write('carol/user/plugins.json', entry('mine'))
  write('carol/user/plugins/mine/.claude-plugin/plugin.json', JSON.stringify({ name: 'mine' }))
  const project = path.join(state.root, 'carol/project')
  write('carol/project/plugins.json', entry('team'))
  write('carol/project/plugins/team/.claude-plugin/plugin.json', JSON.stringify({ name: 'team' }))
  const inProject = await pluginCompatibility('carol', '/work/app')
  expect(inProject.scope).toEqual({ kind: 'project', cwd: '/work/app' })
  expect(inProject.plugins.map((plugin) => plugin.name)).toEqual(['team'])
  // A folder without synced plugins of its own gets the user's, and says so.
  fs.rmSync(path.join(project, 'plugins.json'))
  const elsewhere = await pluginCompatibility('carol', '/work/app')
  expect(elsewhere.scope).toEqual({ kind: 'user', cwd: '/work/app' })
  expect(elsewhere.plugins.map((plugin) => plugin.name)).toEqual(['mine'])
})

it('lists the fields of a ChatGPT-format plugin that no engine gets', async () => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-compat-'))
  write('dave/user/plugins.json', JSON.stringify([{ id: 'apps', dirName: 'apps', sourceRoot: '/src', hooks: {} }]))
  write(
    'dave/user/plugins/apps/.claude-plugin/plugin.json',
    JSON.stringify({
      name: 'apps',
      apps: './.app.json',
      interface: { displayName: 'Apps', defaultPrompt: ['Try it'] },
    }),
  )
  const [plugin] = (await pluginCompatibility('dave')).plugins
  expect(plugin!.notCarried).toEqual([
    'apps: ChatGPT app connectors have no Bridge equivalent',
    'interface.defaultPrompt: starter prompts are not shown',
  ])
  write('dave/user/plugins/apps/.claude-plugin/plugin.json', JSON.stringify({ name: 'apps' }))
  expect((await pluginCompatibility('dave')).plugins[0]!.notCarried).toBeUndefined()
})

it('says which engine a hook is for when the plugin declares it for that one only', async () => {
  state.root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-compat-'))
  const Stop = [{ hooks: [{ type: 'command', command: 'node only.mjs' }], engines: ['codex'] }]
  write(
    'alice/user/plugins.json',
    JSON.stringify([{ id: 'kit@market', dirName: 'kit', sourceRoot: '/src/kit', hooks: { Stop } }]),
  )
  write('alice/user/plugins/kit/.claude-plugin/plugin.json', JSON.stringify({ name: 'kit' }))
  const [kit] = (await pluginCompatibility('alice')).plugins
  const reason = 'the plugin declares it for ChatGPT only'
  expect(kit!.hooks[0]!.engines).toEqual({
    claude: { runs: false, reason },
    codex: { runs: true },
    antigravity: { runs: false, reason },
  })
})
