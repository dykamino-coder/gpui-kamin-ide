import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

import { agyProcessStarted, flushAntigravityForgets, forgetAntigravityTraces } from './antigravity-forget'

const ID = '021c3acb-82ec-4ffb-99e9-db12b8b665a5'
const OTHER = '021d8449-561e-4db6-92fc-fab465f22238'
let root = ''
let appDir = ''
let workspace = ''

const file = (...parts: string[]) => path.join(appDir, ...parts)
const write = (target: string, text: string) => {
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text)
}
const kept = () => [
  JSON.stringify({ display: 'elsewhere', timestamp: 1, workspace: '/elsewhere' }),
  JSON.stringify({ display: 'nested', timestamp: 3, workspace: path.join(workspace, 'sub') }),
]

function seed() {
  for (const id of [ID, OTHER]) {
    write(file('annotations', `${id}.pbtxt`), 'title:"t"')
    write(file('presence', `${id}.lock`), '')
  }
  write(
    file('cache', 'conversation_metadata.json'),
    JSON.stringify({ conversations: { [ID]: { summary: { Preview: 'secret' } }, [OTHER]: { summary: {} } } }),
  )
  write(file('cache', 'last_conversations.json'), JSON.stringify({ [workspace]: ID, '/elsewhere': OTHER }))
  write(
    file('history.jsonl'),
    [JSON.stringify({ display: 'secret prompt', timestamp: 2, workspace }), ...kept(), ''].join('\n'),
  )
}

function expectSharedCleaned() {
  const metadata = JSON.parse(fs.readFileSync(file('cache', 'conversation_metadata.json'), 'utf8'))
  expect(Object.keys(metadata.conversations)).toEqual([OTHER])
  expect(JSON.parse(fs.readFileSync(file('cache', 'last_conversations.json'), 'utf8'))).toEqual({
    '/elsewhere': OTHER,
  })
  expect(fs.readFileSync(file('history.jsonl'), 'utf8')).toBe([...kept(), ''].join('\n'))
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-forget-'))
  appDir = path.join(root, 'antigravity-cli')
  workspace = path.join(root, 'bridge-sessions', 'token-workspace', 'e4beea43-69eb-43d5-b1d5-41e8240ec800')
  holder.dataDir = path.join(root, 'data')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('forgetAntigravityTraces', () => {
  it("removes the conversation's title, presence, cached preview, pointer and prompts; keeps the others", async () => {
    seed()
    await forgetAntigravityTraces(appDir, workspace, ID)
    expect(fs.readdirSync(file('annotations'))).toEqual([`${OTHER}.pbtxt`])
    expect(fs.readdirSync(file('presence'))).toEqual([`${OTHER}.lock`])
    expectSharedCleaned()
    expect(fs.existsSync(path.join(holder.dataDir, 'antigravity-forget-pending.json'))).toBe(false)
  })

  it('leaves the shared files to a running agy and edits them once the last agy exits', async () => {
    seed()
    const before = fs.readFileSync(file('history.jsonl'), 'utf8')
    const release = agyProcessStarted()
    await forgetAntigravityTraces(appDir, workspace, ID)
    // The conversation's own files go at once; the shared ones wait.
    expect(fs.readdirSync(file('annotations'))).toEqual([`${OTHER}.pbtxt`])
    expect(fs.readFileSync(file('history.jsonl'), 'utf8')).toBe(before)
    release()
    await flushAntigravityForgets()
    expectSharedCleaned()
    expect(fs.existsSync(path.join(holder.dataDir, 'antigravity-forget-pending.json'))).toBe(false)
  })

  it('is a no-op on a home without these files', async () => {
    await expect(forgetAntigravityTraces(appDir, workspace, ID)).resolves.toBeUndefined()
  })
})

it.each(['enqueue', 'cache', 'dequeue'])('retains pending deletion after %s EIO', async (stage) => {
  seed()
  const queue = path.join(holder.dataDir, 'antigravity-forget-pending.json')
  const before = JSON.stringify([{ appDir, workspace, id: ID }])
  write(queue, before)
  const fault = Object.assign(new Error('EIO'), { code: 'EIO' })
  try {
    if (stage === 'cache') vi.spyOn(fs.promises, 'readFile').mockRejectedValueOnce(fault)
    else {
      const read = fs.readFileSync
      let reads = 0
      vi.spyOn(fs, 'readFileSync').mockImplementation(
        new Proxy(read, {
          apply(target, self, args) {
            if (String(args[0]) === queue && ++reads === (stage === 'enqueue' ? 1 : 2)) throw fault
            return Reflect.apply(target, self, args)
          },
        }),
      )
    }
    if (stage === 'enqueue') await expect(forgetAntigravityTraces(appDir, workspace, OTHER)).rejects.toThrow('EIO')
    else await flushAntigravityForgets()
  } finally {
    vi.restoreAllMocks()
  }
  if (stage === 'cache')
    expect(JSON.parse(fs.readFileSync(queue, 'utf8'))).toEqual([{ appDir, workspace, id: ID, remaining: ['metadata'] }])
  else expect(fs.readFileSync(queue, 'utf8')).toBe(before)
  await flushAntigravityForgets()
  expectSharedCleaned()
})

it.each([false, true])('recovers a broken deletion queue, partial=%s', async (partial) => {
  seed()
  const queue = path.join(holder.dataDir, 'antigravity-forget-pending.json')
  const before = partial ? JSON.stringify([null, { appDir, workspace, id: ID }, {}]) : '{broken'
  write(queue, before)
  if (partial) await flushAntigravityForgets()
  else await forgetAntigravityTraces(appDir, workspace, ID)
  expectSharedCleaned()
  expect(fs.existsSync(queue)).toBe(false)
  const kept = fs.readdirSync(holder.dataDir).filter((x) => x.startsWith(path.basename(queue) + '.unreadable-'))
  expect(kept).toHaveLength(1)
  expect(fs.readFileSync(path.join(holder.dataDir, kept[0]!), 'utf8')).toBe(before)
})
