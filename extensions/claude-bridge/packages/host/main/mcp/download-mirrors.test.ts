import { afterEach, expect, it, vi } from 'vitest'
import { readGitHubMirror } from './download-mirrors'
import { tokenHash } from '../../sync-namespace'

afterEach(() => { vi.unstubAllGlobals() })

it('reads on demand and honors changes and resets without restarting', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ githubReleasesMirror: 'https://mirror.example/root' }))
    .mockResolvedValueOnce(Response.json({ githubReleasesMirror: null }))
  vi.stubGlobal('fetch', fetch)
  expect(await readGitHubMirror()).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  const read = () => readGitHubMirror('wss://bridge.example/ws', 'fixture')
  expect(await read()).toBe('https://mirror.example/root/')
  expect(await read()).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch).toHaveBeenCalledWith('https://bridge.example/api/sync/' + tokenHash('fixture') + '/download-mirrors',
    expect.objectContaining({ redirect: 'error' }))
  expect(fetch.mock.calls[0][1].headers.Authorization).toContain('fixture')
})

it('refuses incomplete connections, old servers, denied, malformed and invalid mirror responses', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('private', { status: 404 }))
    .mockResolvedValueOnce(new Response('private', { status: 403 }))
    .mockResolvedValueOnce(Response.json({}))
    .mockResolvedValueOnce(Response.json({ githubReleasesMirror: 'http://unsafe.example' }))
    .mockRejectedValueOnce(new Error('private'))
  vi.stubGlobal('fetch', fetch)
  await expect(readGitHubMirror('wss://bridge.example')).rejects.toThrow('Cannot read')
  for (let i = 0; i < 5; ++i)
    await expect(readGitHubMirror('wss://bridge.example', 'fixture')).rejects.toThrow(/^Cannot read GitHub download settings.*retrying\.$/)
  expect(fetch).toHaveBeenCalledTimes(5)
})
