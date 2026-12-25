import { expect, it } from 'vitest'
import { scanAgents } from './components/agents'
import { findMatchingUserDenyRule } from './mcp/user-deny-rules'
import { listEnabledInstalledPlugins } from './plugins/enabled'
import { testHome } from './sources/home.test-support'
import { readProjectHooks } from './sync/project-hooks'

const { at, put } = testHome()

it('takes the .claude of a project, and of a chat in the home folder nothing: that one is Claude Code\'s own', async () => {
  put('.kbridge/plugins/cache/shop/lint/1/.claude-plugin/plugin.json', { name: 'lint' })
  put('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: { 'lint@shop': [{ installPath: at('.kbridge/plugins/cache/shop/lint/1') }] } })
  for (const folder of ['.claude', 'work/.claude']) {
    put(`${folder}/settings.json`, {
      permissions: { deny: ['WebSearch'] }, enabledPlugins: { 'lint@shop': false },
      hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] },
    })
    put(`${folder}/agents/helper.md`, '---\nname: helper\ndescription: x\n---\n')
  }
  const seen = async (folder: string) => ({
    denied: findMatchingUserDenyRule('WebSearch', {}, folder),
    hooks: Object.keys(await readProjectHooks(folder)),
    agents: (await scanAgents(folder, [folder])).map(({ name }) => name),
    plugins: (await listEnabledInstalledPlugins({ cwd: folder })).map(({ name }) => name),
  })
  expect(await seen(at('work'))).toEqual({ denied: 'WebSearch', hooks: ['Stop'], agents: ['helper'], plugins: [] })
  expect(await seen(at('.'))).toEqual({ denied: null, hooks: [], agents: [], plugins: ['lint'] })
})
