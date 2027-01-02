import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import { afterEach, expect, it, vi } from 'vitest'
import { transcriptPathOf } from '../../conversation/native-paths'

const owner = '8a07ae2d-9d0f-4c1e-9a55-000000000001'
const other = '8a07ae2d-9d0f-4c1e-9a55-000000000002'
vi.mock('../../auth/tokens', () => ({
  resolveToken: (key: string) => ({ tokenId: key === 'mine' ? owner : other }),
}))

let root = ''
afterEach(() => {
  vi.unstubAllEnvs()
  if (root) fs.rmSync(root, { recursive: true, force: true })
})

it.each([false, true])('scopes listing and byte ranges to the owner (hidden token=%s)', async (hidden) => {
  const parent = !hidden && os.tmpdir().length > 50 ? os.homedir() : os.tmpdir()
  root = fs.mkdtempSync(path.join(parent, 'export-test-'))
  const home = hidden ? path.join(root, 'x'.repeat(Math.max(1, 201 - root.length))) : root
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.resetModules()
  const { SESSIONS_BASE } = await import('../../pty/session-paths')
  const { registerTranscriptExportRoutes } = await import('./transcripts-export')
  const app = new Hono()
  registerTranscriptExportRoutes(app)
  const request = (key: string, suffix = '') =>
    app.request('/api/dashboard/transcripts' + suffix, { headers: { authorization: 'Bearer ' + key } })

  function seed(tokenDir: string, id: string): void {
    const dir = path.join(SESSIONS_BASE, tokenDir, 'session')
    if (hidden) fs.mkdirSync(dir, { recursive: true })
    const file = transcriptPathOf(dir, id)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '12345')
  }

  // Short names must still work after settings were reaped. A token in the
  // other project's workspace name is never the owner of that project.
  seed(owner, 'one')
  seed(other + '-' + owner + '-app', 'two')
  expect((await app.request('/api/dashboard/transcripts')).status).toBe(401)
  expect(await (await request('mine')).json()).toEqual({ transcripts: [{ conversationId: 'one', size: 5 }] })
  expect(await (await request('mine', '/one?offset=1&len=2')).text()).toBe('23')
  expect((await request('mine', '/two')).status).toBe(404)
  expect((await request('other', '/one')).status).toBe(404)
  expect(await (await request('other', '/two')).text()).toBe('12345')
  const file = transcriptPathOf(path.join(SESSIONS_BASE, owner, 'session'), 'one')
  fs.truncateSync(file, 2)
  expect((await request('mine', '/one?offset=0&len=5')).status).toBe(409)
  fs.renameSync(file, file + '.old')
  fs.writeFileSync(file, 'replaced')
  expect((await request('mine', '/one?offset=0&len=5')).status).toBe(409)
})

it('tells of a folder it could not read instead of passing the rest off as everything', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'export-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.resetModules()
  const { SESSIONS_BASE } = await import('../../pty/session-paths')
  const { registerTranscriptExportRoutes } = await import('./transcripts-export')
  for (const name of ['a', 'b']) {
    const file = transcriptPathOf(path.join(SESSIONS_BASE, owner, name), name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, '12345')
  }
  const refused = path.dirname(transcriptPathOf(path.join(SESSIONS_BASE, owner, 'b'), 'b'))
  const readdir = fs.promises.readdir
  const spy = vi.spyOn(fs.promises, 'readdir').mockImplementation((async (dir: string, options: never) => {
    if (dir === refused) throw Object.assign(new Error('denied'), { code: 'EACCES' })
    return readdir(dir, options)
  }) as never)
  try {
    const app = new Hono()
    registerTranscriptExportRoutes(app)
    const answer = await app.request('/api/dashboard/transcripts', { headers: { authorization: 'Bearer mine' } })
    expect(await answer.json()).toEqual({ transcripts: [{ conversationId: 'a', size: 5 }], unread: 1 })
  } finally {
    spy.mockRestore()
  }
})
