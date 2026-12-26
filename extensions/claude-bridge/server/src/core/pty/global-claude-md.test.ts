import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bridgeClaudeMd } from './bridge-default-claude-md'
import { removeBridgeGlobalClaudeMd } from './global-claude-md'

let home: string
let file: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-'))
  file = path.join(home, '.claude', 'CLAUDE.md')
  fs.mkdirSync(path.dirname(file))
})
afterEach(() => fs.rmSync(home, { recursive: true, force: true }))

const POINTER = 'Bridge standing instructions are in the CLAUDE.md at the current session working directory.\n'

it.each([
  ['their own rules', '# My rules\n\nAlways answer briefly.\n'],
  ['rules that mention Bridge', 'Use Open Claude Bridge.\n\n# Open Claude Bridge — remote session\n'],
  ['their rules under the old pointer', `${POINTER}\nAlways answer briefly.\n`],
  ['an empty file', ''],
])('leaves the user’s file as it is: %s', (_name, text) => {
  fs.writeFileSync(file, text)
  removeBridgeGlobalClaudeMd(home)
  expect(fs.readFileSync(file, 'utf-8')).toBe(text)
})

it.each([
  ['the pointer', POINTER],
  ['the full text', bridgeClaudeMd().replace('# KBridge', '# Open Claude Bridge')],
  ['the first full text', '# Open Claude Bridge — Remote Session\n\nYou are in a container.\n'],
])('takes back what Bridge left there: %s', (_name, text) => {
  fs.writeFileSync(file, text)
  removeBridgeGlobalClaudeMd(home)
  expect(fs.existsSync(file)).toBe(false)
})

it('creates nothing in a home without the file', () => {
  removeBridgeGlobalClaudeMd(home)
  expect(fs.readdirSync(path.join(home, '.claude'))).toEqual([])
})
