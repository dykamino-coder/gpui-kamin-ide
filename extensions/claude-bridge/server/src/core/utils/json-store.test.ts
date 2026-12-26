import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { readJsonStore, writeJsonStore } from './json-store'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'json-store-'))
})
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

it('starts empty, and gives back what was written', () => {
  const file = path.join(dir, 'new', 'store.json')
  expect(readJsonStore(file)).toEqual({})
  writeJsonStore(file, { chat: { model: 'fixture' } })
  expect(readJsonStore(file)).toEqual({ chat: { model: 'fixture' } })
  expect(fs.readdirSync(path.dirname(file))).toEqual(['store.json'])
})

it.each(['{"chat": {"model": "fix', '[]', ''])('keeps an unreadable file (%s) when the next write comes', (content) => {
  const file = path.join(dir, 'store.json')
  fs.writeFileSync(file, content)
  expect(readJsonStore(file)).toEqual({})
  writeJsonStore(file, { other: 1 })
  const kept = fs.readdirSync(dir).filter((name) => name.startsWith('store.json.unreadable-'))
  expect(kept).toHaveLength(1)
  expect(fs.readFileSync(path.join(dir, kept[0]!), 'utf8')).toBe(content)
  expect(readJsonStore(file)).toEqual({ other: 1 })
})
