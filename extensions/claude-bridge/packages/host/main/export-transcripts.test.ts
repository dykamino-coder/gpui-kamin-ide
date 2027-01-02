import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { exportTranscripts } from './export-transcripts'
import { WIRE, WIRE_HEADER } from '@kamin/bridge-client/protocol'
import { heldOnce } from '../held-file.test-support'

let dir: string
const base = 'https://fixture.invalid/api/dashboard/transcripts'
const file = (id: string) => path.join(dir, id + '.jsonl')
const run = (report = vi.fn()) => exportTranscripts('wss://fixture.invalid/', 'test-token', dir, report)
beforeEach(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-bulk-')) })
afterEach(async () => {
  vi.unstubAllGlobals()
  await fs.rm(dir, { recursive: true, force: true })
})

it('reads through an exact range boundary without an extra request and stops at the first size', async () => {
  const batch = 4 * 1024 * 1024
  const body = Buffer.from('x'.repeat(batch - 1) + '🚀')
  const progress = vi.fn()
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.redirect).toBe('error')
    // The token, and the HTTP wire every Bridge request names.
    expect(init.headers).toEqual({ [WIRE_HEADER]: String(WIRE.http), Authorization: 'Bearer test-token' })
    if (url === base) return Response.json({ transcripts: [
      { conversationId: 'a', size: batch - 1 }, { conversationId: 'b', size: batch },
    ] })
    const offset = Number(new URL(url).searchParams.get('offset'))
    const total = url.includes('/a?') ? body.length + (offset ? 10 : 0) : batch
    return new Response(body.subarray(offset, offset + batch), { headers: { 'X-Total-Size': String(total) } })
  })
  vi.stubGlobal('fetch', fetch)
  expect(await run(progress)).toMatchObject({ success: true, count: 2 })
  expect(fetch).toHaveBeenCalledTimes(4)
  expect((await fs.readFile(file('a'))).equals(body)).toBe(true)
  expect((await fs.stat(file('b'))).size).toBe(batch)
  expect(progress.mock.calls.map(([p]) => [p.fileIndex, p.bytes])).toEqual([[0, batch], [1, body.length], [2, batch]])
})

it.each(['early EOF', 'HTTP error', 'extra bytes', 'truncated', 'network'])('keeps the last copy after %s and continues', async fault => {
  await fs.writeFile(file('a'), 'previous')
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === base) return Response.json({ transcripts: [
      { conversationId: 'a', size: 4 }, { conversationId: 'b', size: 2 },
    ] })
    if (url.includes('/b?')) return new Response('ok')
    if (fault === 'network') throw new Error('Connection lost')
    if (fault === 'HTTP error') return new Response('oops', { status: 500 })
    if (fault === 'truncated') return new Response('a', { headers: { 'X-Total-Size': '1' } })
    return new Response(fault === 'extra bytes' ? 'abcde' : 'abc')
  })
  expect(await run()).toMatchObject({ success: false, count: 1, error: expect.stringMatching(/1\/2 failed/) })
  expect(await fs.readFile(file('a'), 'utf8')).toBe('previous')
  expect(await fs.readFile(file('b'), 'utf8')).toBe('ok')
  expect((await fs.readdir(dir)).sort()).toEqual(['a.jsonl', 'b.jsonl'])
})

it('replaces a copy that a scanner holds for a moment', async () => {
  await fs.writeFile(file('a'), 'previous')
  vi.stubGlobal('fetch', async (url: string) =>
    url === base ? Response.json({ transcripts: [{ conversationId: 'a', size: 4 }] }) : new Response('abcd'))
  const held = heldOnce('rename')
  expect(await run()).toMatchObject({ success: true, count: 1 })
  expect(held()).toBe(1)
  expect(await fs.readFile(file('a'), 'utf8')).toBe('abcd')
})

it('rejects ambiguous names and malformed entries without opening paths', async () => {
  const fetch = vi.fn(async () => Response.json({ transcripts: [null, ...['../escape', 'a/b', 'CON', 'x:y'].map(
    conversationId => ({ conversationId, size: 1 }),
  )] }))
  vi.stubGlobal('fetch', fetch)
  expect(await run()).toMatchObject({ success: false, count: 0 })
  expect(fetch).toHaveBeenCalledOnce()
  expect(await fs.readdir(dir)).toEqual([])
})

it('does not call a copy complete when the server could not list everything', async () => {
  vi.stubGlobal('fetch', async (url: string) => url === base
    ? Response.json({ transcripts: [{ conversationId: 'a', size: 2 }], unread: 3 })
    : new Response('ok'))
  expect(await run()).toMatchObject({
    success: false, count: 1, error: 'Some conversations may be missing: the server could not read 3 of its folders or files',
  })
  expect(await fs.readFile(file('a'), 'utf8')).toBe('ok')
})
