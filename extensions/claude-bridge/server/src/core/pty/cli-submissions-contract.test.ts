import { afterEach, expect, it, vi } from 'vitest'
import { receiptCases, receiptTime } from '../../../packages/submission-contract/fixtures.js'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '../../shared/jsonl-types'

vi.mock('./session-input-coordinator', () => ({
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: null, queuedSubmissions: 0 }),
  isTerminalResponseInput: () => false,
  sessionInputPanelOpen: () => false,
  sessionInputAllowed: () => true,
  submitCoordinatedText: (_session: unknown, _text: string, done: (sent: boolean) => void) => done(true),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))
afterEach(() => vi.useRealTimers())
for (const scenario of receiptCases)
  it(`shared contract: ${scenario.name}`, () => {
    vi.useFakeTimers()
    vi.setSystemTime(receiptTime)
    const frames: any[] = []
    const accepted = new Map<string, () => void>()
    const session = {
      id: 'tab',
      engine: 'codex',
      state: 'running',
      ws: { send: (frame: any) => frames.push(frame) },
    } as unknown as PtySession
    const transport: SubmissionTransport = {
      healthy: () => true,
      arm: (_id, done) => {
        done()
        return true
      },
      withdrawSubmission: () => false,
      holdsWhileBusy: false,
      submit: (_text, _fallback, id, done) => {
        if (id && done) accepted.set(id, done)
        return true
      },
    }
    const queue = new CliSubmissions(
      session,
      transport,
      () => true,
      () => false,
    )
    try {
      for (const item of scenario.items) {
        queue.submit(item.id, item.content)
        accepted.get(item.id)?.()
      }
      for (const batch of scenario.batches) {
        if (batch.reconnect) queue.replay()
        queue.transcript(batch.entries as JsonlEntry[])
        const confirmed = [...new Set(frames.filter((frame) => frame.state === 'read').map((frame) => frame.id))].sort()
        expect(confirmed).toEqual([...batch.confirmed].sort())
      }
    } finally {
      queue.close()
    }
  })
