// The client library's examples against a real Bridge server: the session
// WebSocket, admission and a scripted ChatGPT engine run as in production; the
// client is @kamin/bridge-client over the runtime's standard WebSocket.
import { port } from './session-codex-fixture.test-support'
import { describe, expect, it } from 'vitest'
import { runHeadless } from '../../../../packages/client/examples/headless'
import { startChat } from '../../../../packages/client/examples/browser'
import type { SessionState, SubmissionUpdate } from '@kamin/bridge-client'

const serverUrl = () => `http://127.0.0.1:${port}`

describe('@kamin/bridge-client examples', () => {
  it('headless: connect, send, final receipt, drop the transport, resume the conversation, send again', async () => {
    const run = await runHeadless({
      serverUrl: serverUrl(),
      token: 'tok-a',
      cwd: '/work/project',
      engine: 'codex',
      messages: ['first message', 'after the reconnect'],
      timeoutMs: 20_000,
    })
    expect(run.receipts.map((row) => [row.text, row.state])).toEqual([
      ['first message', 'read'],
      ['after the reconnect', 'read'],
    ])
    expect(run.conversationId).toEqual(expect.any(String))
    // The history read back holds both messages (each was read before it settled).
    const said = JSON.stringify(run.history)
    for (const text of ['first message', 'after the reconnect']) expect(said).toContain(text)
    // The reconnect reattached the same server session (its CLI kept running);
    // conversation.startNew() left the conversation for a new session.
    expect(run.sessions).toHaveLength(3)
    expect(run.sessions[1]).toBe(run.sessions[0])
    expect(run.sessions[2]).not.toBe(run.sessions[0])
    expect(run.afterStartNew).not.toBe(run.conversationId)
    expect(run.listenerErrors).toEqual([])
    expect(run.statuses).toEqual([
      'connecting',
      'connected',
      'authenticated',
      'disconnected',
      'connecting',
      'connected',
      'authenticated',
      // startNew() starts the new conversation on the open socket; the server
      // ends the session it had there (its exit is not this client's loss).
      'connected',
      'authenticated',
      'disconnected',
    ])
  }, 60_000)

  it('browser: the chat view gets the status, its row and the receipts', async () => {
    const states: SessionState[] = []
    const rows: SubmissionUpdate[] = []
    const chat = startChat(
      { status: (state) => states.push(state), row: (row) => rows.push(row), frame: () => {} },
      { serverUrl: serverUrl(), token: 'tok-a', cwd: '/work/project', engine: 'codex' },
    )
    try {
      await chat.session.ready(20_000)
      const id = chat.send('from the page')
      expect(id).toEqual(expect.any(String))
      await chat.session.settled(id!, 20_000)
      expect(rows.filter((row) => row.id === id).at(-1)).toMatchObject({ text: 'from the page', state: 'read' })
      expect(states.map((state) => state.status)).toContain('authenticated')
    } finally {
      chat.close()
    }
    expect(states.at(-1)?.status).toBe('disconnected')
  }, 60_000)
})
