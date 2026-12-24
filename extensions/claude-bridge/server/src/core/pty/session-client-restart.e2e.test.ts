// INC-2026-0043: after the IDE was restarted by hand, a chat whose CLI had gone
// on working showed an incomplete history. The client dies here with messages
// still waiting, the CLI answers them without it, and a new client with nothing on disk
// opens the conversation: it must hold every record of the transcript, once and
// in order, while a second chat keeps working.
import fs from 'node:fs'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import { SessionTab, type SessionTabPorts } from '@kamin/bridge-client/host'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { chat, ENGINES, teach, type Engine } from './session-three-engines.test-support'

const todos = { historyChanged: () => {}, restoreMirror: () => {}, nextSession: () => todos }
const ports = {
  socket: nodeSocketFactory(WebSocket as never),
  generation: 0,
  notices: { offerChoice: () => {}, closeChoice: () => {}, deliveryFailed: () => {} },
  skills: async () => [],
  helpCard: () => null,
  permissionRules: () => ({}),
  todos: () => todos,
  workingDirectory: (cwd: string) => cwd,
  commands: () => ({
    action: () => undefined,
    dispose: () => undefined,
    receiveFrame: () => undefined,
    reset: () => undefined,
  }),
  shells: { prewarm: async () => {}, snapshot: () => [], stop: () => {}, disposeAll: () => {} },
  refreshComponents: async () => {},
  journal: () => ({ id: async () => 'journal', pending: async () => [] }),
} as unknown as SessionTabPorts<never>

const opened: SessionTab<never>[] = []
afterEach(() => {
  for (const tab of opened.splice(0)) tab.dispose()
})
async function openTab(engine: Engine, conversationId?: string): Promise<SessionTab<never>> {
  const { config } = await import('../config')
  const connection = { serverUrl: `http://127.0.0.1:${config.port}`, token: 'tok-a', cwd: '/work/project', engine }
  const view = { isDestroyed: () => false, webContents: { send: () => {} } }
  const tab = new SessionTab<never>(connection as never, view as never, 'tab', ports, conversationId)
  opened.push(tab)
  tab.connect()
  return tab
}

type Row = { type: string; uuid?: string }
const said = (rows: readonly Row[]) => rows.filter((e) => e.type === 'user' || e.type === 'assistant')
const uuids = (rows: readonly Row[]) => said(rows).map((e) => e.uuid)
const ask = (tab: SessionTab<never>, engine: Engine, word: string) =>
  tab.submitText(engine === 'claude' ? `/fake-note ${word}` : `remember ${word}`, word)
/** The words the transcript has an answer for. */
const answered = (rows: readonly Row[], words: string[]) => {
  const answers = JSON.stringify(rows.filter((e) => e.type === 'assistant'))
  return words.filter((word) => answers.includes(word))
}

it.each(ENGINES)(
  '%s: a client started after a crash holds the whole transcript once',
  async (engine) => {
    const { getSession } = await import('./session-core')
    const { submissionReceiptIds } = await import('./submission-receipts')
    const neighbour = await chat('codex')
    const before = await openTab(engine)
    await vi.waitFor(() => expect(before.getExtendedState().status).toBe('authenticated'), 20_000)
    const session = getSession(before.getExtendedState().sessionId!)!
    const history = ['one', 'two', 'three', 'four']
    for (const word of history) {
      ask(before, engine, word)
      await vi.waitFor(() => expect(answered(before.getChatEntries(), [word])).toEqual([word]), 20_000)
    }
    const file = () =>
      fs
        .readFileSync(session.jsonlWatcher!.getFilePath()!, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Row)
    // Antigravity's queue sends a third message only after the row of the second one
    // was seen, and with no client attached rows are not read: it goes out on return.
    const unattended = ['harbour', 'lighthouse', 'pier', 'beacon'].slice(0, engine === 'antigravity' ? 2 : 4)
    for (const word of unattended) ask(before, engine, word)
    await vi.waitFor(() => expect(submissionReceiptIds(session)).toEqual(expect.arrayContaining(unattended)), 20_000)

    // The IDE process is gone: no session:end, no close handshake.
    ;(session.ws as unknown as WebSocket).terminate()
    const conversationId = before.getConversationId()!
    before.dispose()
    await teach(neighbour, 'codex', 'neighbour')
    await vi.waitFor(() => expect(answered(file(), unattended)).toEqual(unattended), 30_000)

    const after = await openTab(engine, conversationId)
    await vi.waitFor(() => expect(uuids(after.getChatEntries())).toEqual(uuids(file())), 20_000)
    expect(after.getExtendedState().sessionId).toBe(session.id)
    // What comes next goes on top of it.
    ask(after, engine, 'later')
    await vi.waitFor(() => expect(answered(after.getChatEntries(), ['later'])).toEqual(['later']), 20_000)
    await vi.waitFor(() => expect(uuids(after.getChatEntries())).toEqual(uuids(file())), 20_000)
    expect(new Set(uuids(file())).size).toBe(uuids(file()).length)
    neighbour.close()
  },
  120_000,
)
