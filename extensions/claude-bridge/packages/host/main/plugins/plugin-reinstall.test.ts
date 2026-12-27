import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { initBridgeState } from '../bridge-state'
import { testHome } from '../sources/home.test-support'
import { installFolder, uninstallPlugin } from './operations'
import { removeUnusedCopies } from './unused-copies'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
vi.mock('../hooks/emit-bridge-event', () => ({ emitBridgeHookEvent: vi.fn() }))

const { at, put } = testHome()
beforeEach(() => {
  initBridgeState(at('.kbridge/state'))
  put('source/.claude-plugin/plugin.json', { name: 'kit' })
})
const skill = 'skills/read/SKILL.md'
const install = (version = '1') => installFolder({ source: at('source'), name: 'kit', version })

it('reuses the same files through reinstall, rollback, cleanup marking and uninstall', async () => {
  put('source/' + skill, 'A')
  const { cacheDir, key } = await install()
  const file = path.join(cacheDir, skill)
  put('source/' + skill, 'A')
  expect((await install('2')).cacheDir).toBe(cacheDir)
  await expect(installFolder({
    source: at('source'), name: 'kit',
    check: async () => { throw new Error('rollback') },
  })).rejects.toThrow('rollback')
  expect(fs.readFileSync(file, 'utf8')).toBe('A')
  put('source/' + skill, 'B')
  expect((await install()).cacheDir).not.toBe(cacheDir)
  await removeUnusedCopies()
  expect(fs.existsSync(path.join(cacheDir, '.kbridge-unused'))).toBe(true)
  put('source/' + skill, 'A')
  expect((await install()).cacheDir).toBe(cacheDir)
  await uninstallPlugin(key)
  expect(fs.existsSync(file)).toBe(false)
  expect((await install()).cacheDir).toBe(cacheDir)
  expect(fs.readFileSync(file, 'utf8')).toBe('A')
})

it('leaves a damaged copy alone and reuses the repaired sibling', async () => {
  put('source/' + skill, 'A')
  const { cacheDir } = await install()
  const file = path.join(cacheDir, skill)
  fs.writeFileSync(file, 'X')
  const repaired = (await install()).cacheDir
  expect(repaired.startsWith(cacheDir + '-')).toBe(true)
  expect(fs.readFileSync(file, 'utf8')).toBe('X')
  expect(fs.readFileSync(path.join(repaired, skill), 'utf8')).toBe('A')
  expect((await install()).cacheDir).toBe(repaired)
  expect(fs.readdirSync(path.dirname(cacheDir)).sort()).toEqual([path.basename(cacheDir), path.basename(repaired)])
})
