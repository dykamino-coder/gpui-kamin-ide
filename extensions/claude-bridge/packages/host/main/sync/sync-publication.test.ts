import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { publishSync, resetSyncTimers, syncTarget } from './sync-publication'

const target = syncTarget('wss://fixture.test', 'fixture-ключ🔎')
const collect = async () => ({ skills: {}, agents: {}, commands: {}, plugins: {} })
const project = (projectPath: string) => ({
  projectPath,
  collect: async () => ({ ...await collect(), projectPath, rules: {} }),
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  resetSyncTimers()
})

it('debounces only successful uploads per origin, token and path and expires them at 60 seconds', async () => {
  const fetch = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const now = vi.spyOn(performance, 'now').mockReturnValue(0)
  expect(target.base).toBe('https://fixture.test/api/sync/795fe33564e5168a')
  expect(await publishSync(target, { collect })).toEqual({ ok: true })
  now.mockReturnValue(59_999)
  expect(await publishSync(target, { collect })).toEqual({ ok: true, skipped: true })
  await publishSync(target, project('a'))
  await publishSync(target, project('b'))
  await publishSync(syncTarget('https://other.test', target.token), { collect })
  await publishSync(syncTarget('https://fixture.test', 'other'), { collect })
  expect(fetch).toHaveBeenCalledTimes(5)
  now.mockReturnValue(60_000)
  expect(await publishSync(target, { collect })).toEqual({ ok: true })
  expect(await publishSync(target, project('a'))).toEqual({ ok: true, skipped: true })
  resetSyncTimers()
  await publishSync(target, project('a'))
  expect(fetch).toHaveBeenCalledTimes(7)
})

it('an explicit refresh collects again after a failed read and ordinary callers share its upload', async () => {
  const fetch = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const first = publishSync(target, { collect: async () => { throw new Error('read failed') } })
  const retry = publishSync(target, { collect, force: true })
  const joined = publishSync(target, { collect })
  await expect(first).rejects.toThrow('read failed')
  expect(await retry).toEqual({ ok: true })
  expect(await joined).toEqual({ ok: true })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('allows immediate retry after the server refuses a publication', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('busy', { status: 503 }))
    .mockResolvedValueOnce(new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  expect(await publishSync(target, project('a'))).toEqual({ ok: false, error: 'Project sync failed: 503 busy' })
  expect(await publishSync(target, project('a'))).toEqual({ ok: true })
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('retries an unsuccessful forced refresh even while an earlier success is still recent', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response('{}'))
    .mockResolvedValueOnce(new Response('busy', { status: 503 }))
    .mockResolvedValueOnce(new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  await publishSync(target, project('changed'))
  expect((await publishSync(target, { ...project('changed'), force: true })).ok).toBe(false)
  expect(await publishSync(target, project('changed'))).toEqual({ ok: true })
  expect(fetch).toHaveBeenCalledTimes(3)
})

it('counts both content and provenance against the server node limit', async () => {
  const fetch = vi.fn(async (_url: string, _options: RequestInit) => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const result = await publishSync(target, {
    collect: async budget => {
      const skills: Record<string, string> = {}
      const componentSources: Record<string, string> = {}
      for (let i = 0; i < 13; i++) {
        const dir = 's' + i + '/'
        const keys = Array.from({ length: 1000 }, (_, j) => dir + j)
        for (const key of [dir + 'SKILL.md', ...keys]) {
          skills[key] = 'x'
          componentSources['skills/' + key] = '/source/' + key
        }
        budget.record(skills, keys)
      }
      return { ...await collect(), skills, componentSources }
    },
  })
  expect(result.ok).toBe(true)
  const body = JSON.parse(await new Response(fetch.mock.calls.at(-1)![1].body).text())
  expect(Object.keys(body.skills)).toHaveLength(12013)
  expect(body.skills['s12/SKILL.md']).toBe('x')
  expect(body.componentSources['skills/s12/0']).toBeUndefined()
  expect(body.componentSources['skills/s11/999']).toBe('/source/s11/999')
})

it('renews the upload timeout on demand for bytes, but still aborts a stalled upload', async () => {
  vi.useFakeTimers()
  const large = async () => ({ ...await collect(), skills: { 's/SKILL.md': 'я'.repeat(100_000) } })
  let stalled = false
  let aborted = false
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/published')) return new Response('{"ok":false}')
    const body = init.body as unknown as AsyncIterable<Uint8Array>
    let sent = 0
    for await (const part of body) {
      sent += part.byteLength
      await vi.advanceTimersByTimeAsync(stalled ? 30_001 : 12_000)
      if (init.signal!.aborted) {
        aborted = true
        throw new Error('stalled')
      }
    }
    expect(sent).toBe(Buffer.byteLength(JSON.stringify(await large())))
    expect(sent).toBe(Number((init.headers as Record<string, string>)['Content-Length']))
    return new Response('{}')
  })
  expect((await publishSync(target, { collect: large })).ok).toBe(true)
  expect(aborted).toBe(false)
  expect((await publishSync(target, { collect: large })).skipped).toBe(true)
  stalled = true
  expect((await publishSync(target, { collect: large, force: true })).ok).toBe(false)
  expect(aborted).toBe(true)
})

it('drops oversized skill groups with their file map, never the hook settings or a small neighbour', async () => {
  const files = Array.from({ length: 120 }, (_, i) => 'big/file' + i)
  const fetch = vi.fn(async (url: string, _init: RequestInit) => new Response(url.endsWith('/published') ? '{"ok":false}' : '{}'))
  vi.stubGlobal('fetch', fetch)
  const settings = '{"hooks":{"PreToolUse":[]}}'
  const skills = { ...Object.fromEntries(files.map(key => [key, 'x'.repeat(95_000)])), 'small/SKILL.md': 'keep' }
  const componentSources = Object.fromEntries(Object.keys(skills).map(key => ['skills/' + key, '/' + key]))
  const result = await publishSync(target, { collect: async () => ({ ...await collect(), skills, settings, componentSources }) })
  expect(result.ok).toBe(true)
  expect(JSON.parse(await new Response(fetch.mock.calls.at(-1)![1].body).text())).toEqual({
    ...await collect(), settings, skills: { 'small/SKILL.md': 'keep' }, componentSources: { 'skills/small/SKILL.md': '/small/SKILL.md' },
  })
})

it.each([403, 413, 400])('gives actionable advice for HTTP %s without echoing server details', async status => {
  vi.stubGlobal('fetch', async () => new Response('private response', { status }))
  const result = await publishSync(target, { collect })
  expect(result.advice).toMatch(/Check|Reduce/)
  expect(result.advice).not.toContain('private')
})

it('rejects an oversized mandatory snapshot locally and allows a retry', async () => {
  const fetch = vi.fn(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetch)
  const commands = Object.fromEntries(Array.from({ length: 25000 }, (_, i) => [String(i), 'x']))
  const result = await publishSync(target, { collect: async () => ({ ...await collect(), commands }) })
  expect(result.ok).toBe(false)
  expect(result.error).toContain('exceeds server limits')
  expect(fetch).not.toHaveBeenCalled()
  expect(await publishSync(target, { collect })).toEqual({ ok: true })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('asks before it sends a large upload again, and sends it unless the server has it', async () => {
  let answer = () => new Response('{"ok":true}')
  const fetch = vi.fn(async (url: string, _options: RequestInit) => url.endsWith('/published') ? answer() : new Response('{"ok":true}'))
  vi.stubGlobal('fetch', fetch)
  const large = async () => ({ ...await collect(), skills: { 'large/SKILL.md': 'текст'.repeat(20_000) } })
  const publish = async () => {
    fetch.mockClear()
    expect(await publishSync(target, { collect: large, force: true })).toEqual({ ok: true })
    return fetch.mock.calls.map(([url]) => url.split('/').at(-1))
  }
  expect(await publish()).toEqual(['published'])
  const asked = JSON.parse(String(fetch.mock.calls[0]![1].body))
  // An older server, a server without this content, one that fails, a proxy's page.
  for (const other of [() => new Response('', { status: 404 }), () => new Response('{"ok":false}'),
    () => { throw new Error('reset') }, () => new Response('<html>')]) {
    answer = other
    expect(await publish()).toEqual(['published', 'user'])
  }
  const sent = await new Response(fetch.mock.calls[1]![1].body).text()
  expect(asked).toEqual({ digest: createHash('sha256').update(sent).digest('hex') })
})
it('refers a project to the plugins of the person, and sends them to a server that cannot follow', async () => {
  let known = true
  const fetch = vi.fn(async (url: string, _options: RequestInit) => url.endsWith('/published')
    ? known ? new Response('{"ok":false}') : new Response('', { status: 404 }) : new Response('{"ok":true}'))
  vi.stubGlobal('fetch', fetch)
  const asked: boolean[] = []
  const publish = () => publishSync(target, {
    projectPath: 'p', force: true,
    collect: async (_budget, everything) => {
      asked.push(everything)
      return { ...await collect(), plugins: undefined, projectPath: 'p', rules: {}, ...everything ? { plugins: {} } : { userPlugins: true } }
    },
  })
  const sent = () => JSON.parse(String(fetch.mock.calls.at(-1)![1].body))
  expect(await publish()).toEqual({ ok: true })
  expect(asked).toEqual([false])
  expect(sent()).toMatchObject({ userPlugins: true })
  known = false
  expect(await publish()).toEqual({ ok: true })
  expect(asked).toEqual([false, false, true])
  expect(sent()).toMatchObject({ plugins: {} })
  expect(sent()).not.toHaveProperty('userPlugins')
})
