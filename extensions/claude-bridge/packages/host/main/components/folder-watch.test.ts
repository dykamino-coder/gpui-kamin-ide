import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FolderWatch } from './folder-watch'

let root: string
let project: string
let changed: ReturnType<typeof vi.fn<() => void>>
const watches: FolderWatch[] = []

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-components-')))
  project = path.join(root, 'project')
  fs.mkdirSync(project)
  changed = vi.fn<() => void>()
})
afterEach(() => {
  for (const watch of watches.splice(0)) watch.close()
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms))
const put = (file: string, text = 'x') => {
  const full = path.join(project, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, text)
}
/** Watches, once what was there before is an old story. */
async function watch(base = project, inside = '.claude'): Promise<void> {
  await pause(60)
  watches.push(new FolderWatch(base, inside, changed))
  await pause(250)
  expect(changed).not.toHaveBeenCalled()
}
const told = async (times: number) => {
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledTimes(times) }, { timeout: 5000 })
  await pause(700)
  expect(changed).toHaveBeenCalledTimes(times)
}

it('hears of the first skill of a project that had no .claude folder', async () => {
  await watch()
  put('.claude/skills/tidy/SKILL.md')
  await told(1)
  put('.claude/skills/tidy/SKILL.md', 'other')
  await told(2)
})

it.each(['commands/git/undo.md', 'agents/reviewer.md', 'skills/tidy/notes/more.md'])('hears of a new, a changed and a lost %s', async (file) => {
  put('.claude/skills/other/SKILL.md')
  await watch()
  put(`.claude/${file}`)
  await told(1)
  put(`.claude/${file}`, 'longer')
  await told(2)
  fs.rmSync(path.join(project, '.claude', file))
  await told(3)
})

it('tells a checkout of many files once', async () => {
  await watch()
  for (let i = 0; i < 120; i++) {
    put(`.claude/skills/s${String(i)}/SKILL.md`)
    if (i % 20 === 0) await pause(40)
  }
  await told(1)
})

it('tells a change that never pauses, too', async () => {
  await watch()
  const stop = Date.now() + 4500
  while (Date.now() < stop) {
    put('.claude/skills/tidy/SKILL.md', String(Date.now()))
    await pause(100)
  }
  expect(changed.mock.calls.length).toBeGreaterThan(0)
  expect(changed.mock.calls.length).toBeLessThan(4)
})

it('does not hear of what no component is', async () => {
  put('.claude/skills/tidy/SKILL.md')
  await watch()
  put('src/index.ts')
  put('.claude/settings.local.json')
  put('.claude/worktrees/one/file.ts')
  put('.claude/skills/tidy/node_modules/dep/index.js')
  fs.readFileSync(path.join(project, '.claude/skills/tidy/SKILL.md'))
  await pause(900)
  expect(changed).not.toHaveBeenCalled()
})

it('goes on after the folder was deleted and made again', async () => {
  put('.claude/skills/tidy/SKILL.md')
  await watch()
  fs.rmSync(path.join(project, '.claude'), { recursive: true })
  await told(1)
  put('.claude/skills/tidy/SKILL.md', 'again')
  await told(2)
  put('.claude/skills/tidy/SKILL.md', 'and again')
  await told(3)
})

it('waits for a home folder that does not exist', async () => {
  const home = path.join(root, 'home')
  await watch(home, '')
  fs.mkdirSync(path.join(home, 'agents'), { recursive: true })
  fs.writeFileSync(path.join(home, 'agents', 'reviewer.md'), 'x')
  await told(1)
})

it('follows a skill that is linked into place', async () => {
  const kept = path.join(root, 'elsewhere', 'tidy')
  fs.mkdirSync(kept, { recursive: true })
  fs.writeFileSync(path.join(kept, 'SKILL.md'), 'x')
  fs.mkdirSync(path.join(project, '.claude', 'skills'), { recursive: true })
  fs.symlinkSync(kept, path.join(project, '.claude', 'skills', 'tidy'), 'junction')
  await watch()
  fs.writeFileSync(path.join(kept, 'SKILL.md'), 'other')
  await told(1)
})

it('is silent and holds nothing once closed', async () => {
  put('.claude/skills/tidy/SKILL.md')
  await watch()
  watches[0]!.close()
  put('.claude/skills/tidy/SKILL.md', 'other')
  fs.renameSync(project, `${project}-moved`)
  await pause(600)
  expect(changed).not.toHaveBeenCalled()
})

it('tries a folder that cannot be watched once, not on every change', async () => {
  put('.claude/skills/tidy/SKILL.md')
  const real = fs.watch
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const refused = vi.spyOn(fs, 'watch').mockImplementation(((dir: string, ...rest: never[]) => {
    if (dir.endsWith('skills')) throw new Error('no space for a watch')
    return (real as (...args: unknown[]) => fs.FSWatcher)(dir, ...rest)
  }) as never)
  await watch()
  put('.claude/commands/a.md')
  await told(1)
  expect(refused.mock.calls.filter(([dir]) => String(dir).endsWith('skills'))).toHaveLength(1)
  expect(warned).toHaveBeenCalledOnce()
})
