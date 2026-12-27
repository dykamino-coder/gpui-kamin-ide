import { expect, it, vi } from 'vitest'
import { CodexUploads } from './prompt-input'
import { CodexAgentSession } from './codex-session'
import { CodexHost } from './codex-host'
import { FakeCodexProcess } from './fixtures/fake-process'

const file = 'C:\\work\\sample.png'
const text = 'see\n' + file
const original = { text: 'see', attachments: [{ name: 'sample.png', ext: 'png', path: file }] }
const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
const read = vi.fn(async () => ({ type: 'base64' as const, media_type: 'image/jpeg', data }))
const image = { type: 'image' as const, url: 'data:image/png;base64,' + data }

it('sends client pixels at start and steer in submission order, without a second copy in the journal', async () => {
  const proc = new FakeCodexProcess({
    'thread/start': () => ({ thread: { id: 'one', model: 'test', cwd: '/w', path: null }, model: 'test' }),
    'turn/start': () => ({ turn: { id: 'u1', status: 'inProgress', error: null } }),
    'turn/steer': () => ({ turnId: 'u1' }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  })
  const host = new CodexHost(proc)
  const session = await CodexAgentSession.start({ host, cwd: '/w', model: 'test' })
  const uploads = new CodexUploads()
  const gate = Promise.withResolvers<void>()
  try {
    const first = session.send(
      uploads.prompt(
        text,
        original,
        async () => {
          await gate.promise
          return read()
        },
        'one',
      ),
      'one',
      () => ({ text: 'context', delivered: vi.fn() }),
    )
    const second = session.send(uploads.prompt(text, original, read, 'two'), 'two')
    await Promise.resolve()
    expect(proc.requests('turn/start')).toHaveLength(0)
    gate.resolve()
    await Promise.all([first, second])
    expect(proc.requests('turn/start')[0]).toMatchObject({
      clientUserMessageId: 'one',
      input: [{ text: 'context' }, { text }, image],
    })
    expect(proc.requests('turn/steer')[0]).toMatchObject({ clientUserMessageId: 'two', input: [{ text }, image] })
    const echo = {
      kind: 'message.user' as const,
      id: 'one',
      turnId: 'u1',
      threadId: 'one',
      at: 0,
      text,
      media: [image, { type: 'image' as const, url: 'https://other.invalid' }],
    }
    expect(uploads.project({ ...echo, text: 'envelope' }, 'one')).toMatchObject({ media: [echo.media[1]] })
    expect(uploads.project(echo, 'unrelated')).toMatchObject({ media: echo.media })
  } finally {
    gate.resolve()
    await session.stop()
    await host.close()
  }
})

it('ignores plain paths', () => {
  const uploads = new CodexUploads()
  expect(uploads.prompt(text, undefined, read)).toBe(text)
})

it('delivers the manifest even when a message file replaced the text', async () => {
  const readFile = vi.fn(async () => read())
  const draft = {
    text: 'a'.repeat(20481),
    attachments: [
      ...original.attachments,
      { path: '/docs.png', name: 'docs.png', ext: '/' },
      { path: '/notes.txt', name: 'notes.txt', ext: 'txt' },
      { path: '/b.jpg', name: 'b.jpg', ext: 'jpg' },
    ],
  }
  const prompt = new CodexUploads().prompt('read the message file', draft, readFile)
  if (typeof prompt === 'string') throw Error('lost images')
  expect(await prompt()).toMatchObject([{ text: 'read the message file' }, image, image])
  expect(readFile.mock.calls).toEqual([[file], ['/b.jpg']])
})
it('does not silently deliver only text if the submitted image cannot be read', async () => {
  const prompt = new CodexUploads().prompt(text, original, async () => {
    throw new Error('offline')
  })
  if (typeof prompt === 'string') throw Error('lost image')
  await expect(prompt()).rejects.toThrow('offline')
})
