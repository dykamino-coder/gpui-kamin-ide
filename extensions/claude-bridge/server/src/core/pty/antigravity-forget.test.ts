import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forgetAntigravityTraces } from './antigravity-forget'

const ID = '021c3acb-82ec-4ffb-99e9-db12b8b665a5'
const OTHER = '021d8449-561e-4db6-92fc-fab465f22238'
let appDir = ''
let workspace = ''

const file = (...parts: string[]) => path.join(appDir, ...parts)
const write = (target: string, text: string) => {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
}

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-forget-'))
  appDir = path.join(root, 'antigravity-cli')
  workspace = path.join(root, 'bridge-sessions', 'token-workspace', 'session-dir')
})
afterEach(() => fs.rmSync(path.dirname(appDir), { recursive: true, force: true }))

describe('forgetAntigravityTraces', () => {
  it("removes the conversation's title, presence, cached preview, pointer and prompts; keeps the others", () => {
    for (const id of [ID, OTHER]) {
      write(file('annotations', `${id}.pbtxt`), 'title:"t"')
      write(file('presence', `${id}.lock`), '')
    }
    write(
      file('cache', 'conversation_metadata.json'),
      JSON.stringify({ conversations: { [ID]: { summary: { Preview: 'secret' } }, [OTHER]: { summary: {} } } }),
    )
    write(file('cache', 'last_conversations.json'), JSON.stringify({ [workspace]: ID, '/elsewhere': OTHER }))
    const kept = [
      JSON.stringify({ display: 'elsewhere', timestamp: 1, workspace: '/elsewhere' }),
      JSON.stringify({ display: 'nested', timestamp: 3, workspace: path.join(workspace, 'sub') }),
    ]
    write(
      file('history.jsonl'),
      [JSON.stringify({ display: 'secret prompt', timestamp: 2, workspace }), ...kept, ''].join('\n'),
    )

    forgetAntigravityTraces(appDir, workspace, ID)

    expect(fs.readdirSync(file('annotations'))).toEqual([`${OTHER}.pbtxt`])
    expect(fs.readdirSync(file('presence'))).toEqual([`${OTHER}.lock`])
    const metadata = JSON.parse(fs.readFileSync(file('cache', 'conversation_metadata.json'), 'utf8'))
    expect(Object.keys(metadata.conversations)).toEqual([OTHER])
    expect(JSON.parse(fs.readFileSync(file('cache', 'last_conversations.json'), 'utf8'))).toEqual({
      '/elsewhere': OTHER,
    })
    expect(fs.readFileSync(file('history.jsonl'), 'utf8')).toBe([...kept, ''].join('\n'))
  })

  it('is a no-op on a home without these files', () => {
    expect(() => forgetAntigravityTraces(appDir, workspace, ID)).not.toThrow()
  })
})
