import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { countPluginContents } from '../ipc/plugins/content-scan'
import { readPluginJson } from './json-file'

let dir: string
const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-json-')); warn.mockClear() })
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it('takes a missing file as an ordinary answer', () => {
  expect(readPluginJson(undefined)).toBeNull()
  expect(readPluginJson(path.join(dir, 'none.json'))).toBeNull()
  expect(warn).not.toHaveBeenCalled()
})

it('names a broken file once, and again after it was mended and broken', () => {
  const file = path.join(dir, 'plugin.json')
  fs.writeFileSync(file, '{ "token": SECRET')
  expect(readPluginJson(file)).toBeNull()
  expect(readPluginJson(file)).toBeNull()
  expect(warn).toHaveBeenCalledTimes(1)
  expect(warn.mock.calls[0]![0]).toBe(`[plugins] ${file} cannot be read: it is not valid JSON`)
  fs.writeFileSync(file, '{ "name": "a" }')
  expect(readPluginJson(file)).toEqual({ name: 'a' })
  fs.writeFileSync(file, '{ "name": ')
  readPluginJson(file)
  expect(warn).toHaveBeenCalledTimes(2)
})

it('counts the rest of a plugin whose LSP file is broken, and names that file', () => {
  fs.mkdirSync(path.join(dir, 'commands'))
  fs.writeFileSync(path.join(dir, 'commands', 'go.md'), 'go')
  fs.writeFileSync(path.join(dir, '.lsp.json'), '{')
  expect(countPluginContents(dir, { name: 'a' })).toMatchObject({ commands: 1, lspServers: 0 })
  expect(warn.mock.calls.flat().join(' ')).toContain('.lsp.json')
})
