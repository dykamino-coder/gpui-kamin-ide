import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { prepareAntigravityHome, releaseAntigravityHomeForTests } from './antigravity-home'
import { forgetAntigravityTraces, flushAntigravityForgets } from './antigravity-forget'
import fsp from 'node:fs/promises'
const h = vi.hoisted(() => ({ dir: '' }))
vi.mock('../stats/database/lifecycle', async (orig) => ({
  ...(await orig<typeof import('../stats/database/lifecycle')>()),
  getDataDir: () => h.dir,
}))
beforeEach(() => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  releaseAntigravityHomeForTests()
  fs.rmSync(h.dir, { recursive: true, force: true })
})
it('preserves the original hooks bytes when invalid UTF8 decodes to apparently parseable JSON', () => {
  const dir = path.join(h.dir, '.gemini', 'config')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'hooks.json')
  const raw = Buffer.concat([Buffer.from('{"custom":"'), Buffer.from([0xff]), Buffer.from('"}')])
  fs.writeFileSync(file, raw)
  prepareAntigravityHome(h.dir)
  expect(
    fs
      .readdirSync(dir)
      .filter((n) => n.startsWith('hooks.json'))
      .some((n) => fs.readFileSync(path.join(dir, n)).equals(raw)),
  ).toBe(true)
})
it('a damaged metadata cache must not retain the healthy history of other deleted chats', async () => {
  const app = path.join(h.dir, 'app'),
    cache = path.join(app, 'cache')
  fs.mkdirSync(cache, { recursive: true })
  const meta = path.join(cache, 'conversation_metadata.json')
  fs.writeFileSync(meta, '{torn')
  const history = path.join(app, 'history.jsonl')
  const ids = ['a', 'b', 'keep']
  const dir = (id: string) => path.join(h.dir, 'work-' + id)
  fs.writeFileSync(
    history,
    ids.map((id) => JSON.stringify({ workspace: dir(id), display: 'question-' + id })).join('\n') + '\n',
  )
  const last = path.join(cache, 'last_conversations.json')
  fs.writeFileSync(last, JSON.stringify(Object.fromEntries(ids.map((id) => [dir(id), id]))))
  for (const id of ['a', 'b']) await forgetAntigravityTraces(app, dir(id), id)
  await flushAntigravityForgets()
  const remaining = fs
    .readFileSync(history, 'utf8')
    .trim()
    .split('\n')
    .map((row) => JSON.parse(row).display)
  const links = Object.values(JSON.parse(fs.readFileSync(last, 'utf8')))
  expect(fs.readFileSync(meta, 'utf8')).toBe('{torn')
  const later = JSON.stringify({ workspace: dir('a'), display: 'a later chat' })
  fs.appendFileSync(history, later + '\n')
  fs.writeFileSync(meta, '{"conversations":{"a":{},"b":{},"keep":{}}}')
  await flushAntigravityForgets()
  expect(Object.keys(JSON.parse(fs.readFileSync(meta, 'utf8')).conversations)).toEqual(['keep'])
  expect(fs.readFileSync(history, 'utf8')).toContain(later)
  expect({ remaining, links }).toEqual({ remaining: ['question-keep'], links: ['keep'] })
})

it('stat EIO for prompt history must not acknowledge the deletion job', async () => {
  const app = path.join(h.dir, 'app'),
    workspace = path.join(h.dir, 'work-a')
  fs.mkdirSync(app)
  const file = path.join(app, 'history.jsonl')
  fs.writeFileSync(file, JSON.stringify({ display: 'question-a', workspace }) + '\n')
  const stat = fsp.stat
  const probe = vi.spyOn(fsp, 'stat').mockImplementation(
    new Proxy(stat, {
      apply(target, self, args) {
        if (args[0] === file) return Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' }))
        return Reflect.apply(target, self, args)
      },
    }),
  )
  await forgetAntigravityTraces(app, workspace, 'a')
  expect(probe).toHaveBeenCalledWith(file)
  probe.mockRestore()
  const queued = fs.existsSync(path.join(h.dir, 'antigravity-forget-pending.json'))
  await flushAntigravityForgets()
  expect({ queued, residue: fs.readFileSync(file, 'utf8').includes('question-a') }).toEqual({
    queued: true,
    residue: false,
  })
})
