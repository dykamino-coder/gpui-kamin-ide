import { afterEach, expect, it, vi } from 'vitest'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import { PromptFooter } from './prompt-footer'
import { CliSubmissions } from './cli-submissions'
import { inputActivity } from './input-activity'
import type { PtySession } from '../types/pty'

vi.mock('./antigravity-catalog', () => ({
  lastAntigravityModels: () => [{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }],
}))
vi.mock('./session-input-coordinator', async (original) => ({
  ...(await original<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: { send(frame: unknown): void }, frame: unknown) => ws.send(frame) }))

const frame = (hint: string) => `\x1b[H\x1b[2Jhistory\r\n────────────\r\n> \r\n────────────\r\n${hint}`
const cleanups: Array<() => void> = []
function fixture() {
  const frames: Array<{ actions: string[] }> = []
  const session = {
    id: 'agy-send-now',
    state: 'running',
    ws: { send: (f: (typeof frames)[number]) => frames.push(f) },
  } as unknown as PtySession
  const footer = new PromptFooter({ grammar: antigravityInputGrammar, changed: () => inputActivity(session) })
  const steer = vi.fn((_text: string, accepted: () => void) => {
    accepted()
    return true
  })
  const queue = new CliSubmissions(
    session,
    {
      holdsWhileBusy: true,
      healthy: () => true,
      submit: () => true,
      arm: () => false,
      withdrawSubmission: () => false,
      steer,
      steerWait: () => footer.wait(0, true),
    },
    () => true,
    () => true,
  )
  const f = {
    footer,
    queue,
    frames,
    steer,
    paint: async (data: string) => {
      footer.output(data)
      await new Promise<void>((resolve) => footer.screen.flush(resolve))
    },
  }
  cleanups.push(() => {
    queue.close()
    footer.dispose()
  })
  return f
}
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.useRealTimers()
})

it.each(['esc to cancelGemini 4 Neon · low', 'esc to cancelplan · Gemini 4 Neon · low'])(
  'offers Send now for the complete native busy footer %s',
  async (hint) => {
    const f = fixture()
    await f.paint(frame(hint))
    f.queue.submit('queued', 'Include the checksum')
    expect(f.frames.at(-1)!.actions).toEqual(['cancel', 'push', 'interrupt'])
    f.queue.action('queued', 'push')
    expect(f.steer).toHaveBeenCalledOnce()
    expect(f.footer.ready(0)).toBe(false)
  },
)

it('updates advertised actions when only the complete busy footer is repainted', async () => {
  const f = fixture()
  f.queue.submit('queued', 'Include the checksum')
  expect(f.frames.at(-1)!.actions).not.toContain('push')
  await f.paint(frame('Gemini 4 Neon · low'))
  await f.paint('\x1b[5;1H\x1b[2Kesc to cancel Gemini 4 Neon · low')
  expect(f.footer.screen.current).toMatchObject({ kind: 'busy', complete: true })
  expect(f.frames.at(-1)!.actions).toContain('push')
  expect(f.footer.ready(0)).toBe(false)
})

it('requires a full frame again after a partial editor or busy footer', async () => {
  const f = fixture()
  await f.paint(frame('esc to cancel Gemini 4 Neon · low'))
  f.queue.submit('queued', 'Include the checksum')
  expect(f.frames.at(-1)!.actions).toContain('push')
  await f.paint('\x1b[3;1H\x1b[2Kes')
  expect(f.frames.at(-1)!.actions).not.toContain('push')
  await f.paint('\x1b[3;1H\x1b[2K> ')
  await f.paint('\x1b[5;1H\x1b[2Kesc to cancel Gemini 4 Neon · low')
  expect(f.frames.at(-1)!.actions).not.toContain('push')
  await f.paint(frame('esc to cancel Gemini 4 Neon · low'))
  expect(f.frames.at(-1)!.actions).toContain('push')
  await f.paint('\x1b[5;1H\x1b[2Kesc to cancel Gemini 4 Neon · lo')
  expect(f.frames.at(-1)!.actions).not.toContain('push')
})
