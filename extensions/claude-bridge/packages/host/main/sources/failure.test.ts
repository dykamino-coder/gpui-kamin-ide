import fs from 'node:fs'
import { expect, it } from 'vitest'
import { explain } from './failure'
import { testHome } from './home.test-support'

const { at, put } = testHome()
const caught = (run: () => unknown): unknown => { try { run() } catch (error) { return error } throw new Error('It did not fail') }

it('names the file that lies where a folder is needed, and keeps the words of the system', () => {
  put('.kbridge/rules', 'a file')
  for (const folder of ['.kbridge/rules', '.kbridge/rules/style', '.kbridge/rules/style/deeper']) {
    const error = caught(() => fs.mkdirSync(at(folder), { recursive: true })) as Error
    expect(explain(error)).toEqual({ error: '~/.kbridge/rules is a file, a folder is needed.', detail: error.message })
  }
})

it.each([
  ['ENOENT', '~/.claude/skills/a is no longer there.'],
  ['EACCES', 'KBridge has no access to ~/.claude/skills/a.'],
  ['EBUSY', '~/.claude/skills/a is in use by another program.'],
  ['ENOSPC', 'The disk is full.'],
])('says %s in words', (code, error) => {
  const cause = Object.assign(new Error(`${code}: raw`), { code, path: at('.claude/skills/a') })
  expect(explain(cause)).toEqual({ error, detail: `${code}: raw` })
})

it('leaves an error in words, or one it does not know, as it is', () => {
  expect(explain(new Error('The plugin is damaged.'))).toEqual({ error: 'The plugin is damaged.' })
  expect(explain(Object.assign(new Error('EWEIRD: x'), { code: 'EWEIRD', path: at('a') }))).toEqual({ error: 'EWEIRD: x' })
})
