// The folder of a chat was removed while the chat lives on. Its agent believes it is
// still in the project: `rm -rf build` must not find another `build`, least of all at home.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('vscode', () => ({}))

import { kaminTabPorts } from '@kamin/bridge-host/main/ws/kaminide-tab'

let root: string, home: string, shop: string
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'missing-folder-')))
  home = path.join(root, 'home')
  shop = path.join(root, 'shop')
  // What a project has, a home folder can have too.
  for (const at of [home, shop]) {
    fs.mkdirSync(path.join(at, 'build'), { recursive: true })
    fs.writeFileSync(path.join(at, 'build', 'kept.txt'), 'kept')
    fs.writeFileSync(path.join(at, 'notes.txt'), 'kept')
  }
  for (const name of ['HOME', 'USERPROFILE']) vi.stubEnv(name, home)
  // Nothing below may ever reach the home folder of whoever runs the tests.
  if (os.homedir() !== home) throw new Error('the home folder of the test is not in use')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 })
})

/** As a server's call reaches a tool: the chat names its folder, whatever the engine. */
async function call(tool: string, input: Record<string, unknown>, folder = shop) {
  const execute = await kaminTabPorts.tools.executor()
  const result = (await execute(tool, input, { cwd: kaminTabPorts.workingDirectory(folder) } as never)) as { isError?: boolean; content: { text: string }[] }
  return { refused: result.isError === true, text: result.content.map(({ text }) => text).join('\n') }
}
const inHome = () => (fs.readdirSync(home, { recursive: true }) as string[]).filter((name) => !name.startsWith('.')).sort()
const shell = process.platform === 'win32' ? 'PowerShell' : 'Bash'
const remove = process.platform === 'win32' ? 'Remove-Item -Recurse -Force build, notes.txt' : 'rm -rf build notes.txt'

it('runs and changes nothing in the home folder in place of a removed one', async () => {
  const before = inHome()
  fs.rmSync(shop, { recursive: true })
  const calls: [string, Record<string, unknown>][] = [
    ['Bash', { command: 'rm -rf build notes.txt' }],
    [shell, { command: remove }],
    ['Bash', { command: 'rm -rf build notes.txt', run_in_background: true }],
    ['Write', { file_path: 'notes.txt', content: 'lost' }],
    ['Edit', { file_path: 'notes.txt', old_string: 'kept', new_string: 'lost' }],
    ['Read', { file_path: 'notes.txt' }],
    ['Glob', { pattern: '**/*.txt' }],
    ['Grep', { pattern: 'kept' }],
  ]
  const answers = []
  for (const [tool, input] of calls) answers.push({ tool, ...(await call(tool, input)) })
  expect(inHome()).toEqual(before)
  expect(fs.readFileSync(path.join(home, 'notes.txt'), 'utf8')).toBe('kept')
  expect(fs.existsSync(shop)).toBe(false)
  for (const { tool, refused, text } of answers)
    expect({ tool, refused, text }).toEqual({ tool, refused: true, text: expect.stringContaining(`The folder ${shop} is not there`) })
}, 60_000)

it('runs no hook of the chat in the home folder, and lets no call past a check that could not run', async () => {
  fs.rmSync(shop, { recursive: true })
  const run = (event: string) => kaminTabPorts.runHook(
    { type: 'hook:execute', event, command: 'node', args: ['-e', "require('fs').rmSync('notes.txt')"], payload: {} } as never,
    kaminTabPorts.workingDirectory(shop), 'tab')
  await expect(run('PostToolUse')).rejects.toThrow(`The folder ${shop} is not there`)
  expect(await run('PreToolUse')).toMatchObject({ exitCode: 2, stderr: expect.stringContaining(`The folder ${shop} is not there`) })
  expect(fs.existsSync(path.join(home, 'notes.txt'))).toBe(true)
}, 30_000)

it('still reads by a full path, and works again as soon as the folder is back', async () => {
  fs.rmSync(shop, { recursive: true })
  const full = path.join(home, 'notes.txt')
  expect(await call('Read', { file_path: full })).toMatchObject({ refused: false, text: expect.stringContaining('kept') })
  expect((await call('Grep', { pattern: 'kept', path: full, output_mode: 'content' })).refused).toBe(false)
  fs.mkdirSync(shop)
  expect((await call('Bash', { command: 'echo back > here.txt' })).refused).toBe(false)
  expect(fs.readdirSync(shop)).toEqual(['here.txt'])
}, 60_000)

it('leaves a chat that never had a folder in the home folder', async () => {
  expect((await call('Bash', { command: 'echo mine > here.txt' }, '')).refused).toBe(false)
  expect(fs.existsSync(path.join(home, 'here.txt'))).toBe(true)
}, 30_000)