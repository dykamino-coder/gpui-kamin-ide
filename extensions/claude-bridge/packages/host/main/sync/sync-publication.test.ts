import { afterEach, expect, it, vi } from 'vitest'
import { publishSync, resetSyncTimers, syncTarget } from './sync-publication'

const target = syncTarget('wss://fixture.test', 'fixture-ключ🔎')
const collect = async () => ({ skills: {}, agents: {}, commands: {}, plugins: {} })
const project = (projectPath: string) => ({
  projectPath,
  collect: async () => ({ ...await collect(), projectPath, rules: {} }),
})

afterEach(() => {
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
  const body = JSON.parse(String(fetch.mock.calls[0]![1].body))
  expect(Object.keys(body.skills)).toHaveLength(12013)
  expect(body.skills['s12/SKILL.md']).toBe('x')
  expect(body.componentSources['skills/s12/0']).toBeUndefined()
  expect(body.componentSources['skills/s11/999']).toBe('/source/s11/999')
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
