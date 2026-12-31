import { expect, it } from 'vitest'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { listSource } from './transfer'

const { put, json, states, keys } = testHome()
const command = (text: string) => ({ type: 'command', command: text })
const hooks = () => json('.kbridge/settings.json').hooks

it('brings each hook on its own, beside the hooks of Bridge', async () => {
  put('.claude/settings.json', { hooks: {
    PreToolUse: [{ matcher: 'Bash', hooks: [command('guard'), command('log')] }], Stop: [{ hooks: [command('say done')] }] } })
  put('.kbridge/settings.json', { enabledPlugins: { 'a@m': true }, hooks: { PreToolUse: [{ matcher: 'Edit', hooks: [command('mine')] }] } })
  const { items } = await listSource('claude')
  expect(items.map(({ name, description, state }) => [name, description, state])).toEqual([
    ['PreToolUse · Bash', 'guard', 'new'], ['PreToolUse · Bash', 'log', 'new'], ['Stop', 'say done', 'new']])
  await takeFromSource('claude', [items[0]!.key, items[2]!.key])
  expect(json('.kbridge/settings.json')).toEqual({ enabledPlugins: { 'a@m': true }, hooks: {
    PreToolUse: [{ matcher: 'Edit', hooks: [command('mine')] }, { matcher: 'Bash', hooks: [command('guard')] }],
    Stop: [{ hooks: [command('say done')] }] } })
  expect((await listSource('claude')).items.map(({ state }) => state)).toEqual(['same', 'new', 'same'])
})

it('replaces a brought hook with its changed text and does not run both', async () => {
  put('.claude/settings.json', { hooks: { Stop: [{ hooks: [command('one'), command('two')] }] } })
  await takeFromSource('claude', await keys())
  put('.claude/settings.json', { hooks: { Stop: [{ hooks: [command('one, better'), command('two')] }] } })
  expect((await listSource('claude')).items.map(({ description, state }) => [description, state]))
    .toEqual([['one, better', 'changed'], ['two', 'same']])
  await takeFromSource('claude', await keys())
  expect(hooks()).toEqual({ Stop: [{ hooks: [command('one, better'), command('two')] }] })
  expect((await listSource('claude')).items.map(({ state }) => state)).toEqual(['same', 'same'])
  put('.kbridge/settings.json', { hooks: {} })
  expect((await listSource('claude')).items.map(({ state }) => state)).toEqual(['removed', 'removed'])
})

it('adds what is denied to the rules of Bridge, each for the same files as before', async () => {
  put('.claude/settings.json', { permissions: { allow: ['Bash'], deny: ['Read(/private/**)', 'Read(//etc/**)', 'Bash(rm:*)'] } })
  put('.kbridge/settings.json', { permissions: { deny: ['WebFetch'] } })
  expect(await states()).toEqual({ 'setting Denied tools and files': 'both' })
  await takeFromSource('claude', await keys())
  expect(json('.kbridge/settings.json').permissions).toEqual({ deny: ['WebFetch', 'Read(~/.claude/private/**)', 'Read(//etc/**)', 'Bash(rm:*)'] })
  expect(await states()).toEqual({ 'setting Denied tools and files': 'same' })
})

it('brings the status line and the switch of all hooks, and no setting that Bridge does not use', async () => {
  put('.claude/settings.json', { model: 'opus', env: { A: '1' }, theme: 'dark', statusLine: { type: 'command', command: 'line' }, disableAllHooks: true, hooks: { Stop: [{ hooks: [command('x')] }] } })
  const { items } = await listSource('claude')
  expect(items.map(({ name, off }) => [name, off])).toEqual([['Stop', true], ['Status line', undefined], ['All hooks turned off', undefined]])
  await takeFromSource('claude', items.map(({ key }) => key))
  expect(json('.kbridge/settings.json')).toEqual({
    hooks: { Stop: [{ hooks: [command('x')] }] }, statusLine: { type: 'command', command: 'line' }, disableAllHooks: true })
})
