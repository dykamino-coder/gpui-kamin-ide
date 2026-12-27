import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import { CodexHeldSubmissions } from './codex-held-submissions'
import { beginConfiguration, configurationPending } from './session-configuration-gate'
import { registerSubmission } from './submission-receipts'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send(frame: unknown): void }, frame: unknown) => ws.send(frame),
}))

it.each(['claude', 'codex', 'antigravity'])('Cancel returns the unsent draft while %s starts', (engine) => {
  const frames: unknown[] = []
  const session = {
    id: 'starting',
    engine,
    state: 'running',
    ws: { send: (frame: unknown) => frames.push(frame) },
  } as unknown as PtySession
  const ready = beginConfiguration(session)
  const original = { text: 'read this', attachments: [{ path: '/work/a.txt', name: 'a.txt', ext: 'txt' }] }
  const id = 'waiting'
  const text = 'read this\n/work/a.txt'
  registerSubmission(session, id, text, { original })
  const deliver = vi.fn(() => true)
  const mod = {
    healthy: () => !configurationPending(session),
    holdsWhileBusy: true,
    submit: deliver,
  } as unknown as SubmissionTransport
  const queue =
    engine === 'codex'
      ? new CodexHeldSubmissions(session, () => false, deliver)
      : new CliSubmissions(
          session,
          mod,
          () => false,
          () => false,
        )
  try {
    if (queue instanceof CliSubmissions) queue.submit(id, text)
    else queue.hold({ id, text, userText: text, createdAt: Date.now() })
    expect(frames.at(-1)).toMatchObject({ id, state: 'queued', actions: expect.arrayContaining(['cancel']) })
    queue.action(id, 'cancel')
    ready()
    if (queue instanceof CliSubmissions) queue.changed()
    expect(deliver).not.toHaveBeenCalled()
    expect(frames.at(-1)).toMatchObject({
      sessionId: session.id,
      id,
      state: 'cancelled',
      rejected: true,
      restore: original,
    })
  } finally {
    queue.close()
  }
})
