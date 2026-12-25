// MessageDisplay through the real journal watcher (session-jsonl-wiring.ts +
// JsonlWatcher) over a real journal file: a message the page receives from the
// live tail runs the hook once; the same journal restored in a new server run,
// replayed to a reconnected page or re-read after a rewrite runs nothing.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const dispatch = vi.hoisted(() => vi.fn())
vi.mock('./dispatcher', () => ({ dispatchHook: dispatch }))

import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { CodexTranscriptProjector } from '../codex/transcript'
import { computeProjectSlug } from '../conversation/native-paths'
import { attachSessionJsonlWatcher } from '../pty/session-jsonl-wiring'
import type { PtySession } from '../types/pty'
import { hookCapability, selectEngineHooks } from './hook-capabilities'
import { noteDisplayedMessages } from './message-display'
import { clearSession, registerSessionHooks } from './registry'

type Engine = 'claude' | 'codex' | 'antigravity'
const ok = { stdout: '', stderr: '', exitCode: 0, outcome: 'success' as const, durationMs: 1 }

class Page extends EventEmitter {
  readyState = 1
  bufferedAmount = 0
  frames: Array<Record<string, any>> = []
  send = (raw: string, a?: unknown, b?: unknown) => {
    this.frames.push(JSON.parse(raw))
    for (const done of [a, b]) if (typeof done === 'function') done()
  }
  /** Journal records this page received, live or as replay. */
  received = (replay: boolean) =>
    this.frames
      .filter((f) => f.type === 'jsonl:entries' && !!f.replay === replay)
      .flatMap((f) => f.entries.map((e: { uuid: string }) => e.uuid))
  replayed = () => this.frames.some((f) => f.type === 'jsonl:status' && f.replayComplete)
}

/** The journal records each engine's projection writes (codex: its real projector). */
const codex = new CodexTranscriptProjector('/work')
const at = { threadId: 'thread', at: 1_700_000_000_000 }
const rows = {
  codex: {
    user: (id: string, text: string) => codex.project({ ...at, kind: 'message.user', id, turnId: 't', text }),
    assistant: (id: string, text: string) => codex.project({ ...at, kind: 'message.assistant', id, turnId: 't', text }),
    reasoning: (id: string) =>
      codex.project({ ...at, kind: 'reasoning', id, turnId: 't', summary: ['thinking'], content: [] }),
  },
  antigravity: {
    user: (id: string, text: string) => [agy(id, 'user', { role: 'user', content: text })],
    assistant: (id: string, text: string) => [
      agy(id, 'assistant', { id, role: 'assistant', content: [{ type: 'text', text }] }),
    ],
    reasoning: (id: string) => [
      agy(id, 'assistant', { id, role: 'assistant', content: [{ type: 'thinking', thinking: 'thinking' }] }),
    ],
  },
}
function agy(uuid: string, type: string, message: unknown) {
  return { type, uuid, parentUuid: null, sessionId: 'native', engine: 'antigravity', message }
}

const dirs: string[] = []
const sessions: PtySession[] = []
function journal(): { settingsDir: string; file: string } {
  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-display-'))
  dirs.push(settingsDir)
  const slugDir = path.join(settingsDir, 'projects', computeProjectSlug(settingsDir))
  fs.mkdirSync(slugDir, { recursive: true })
  return { settingsDir, file: path.join(slugDir, 'thread.jsonl') }
}
const write = (file: string, records: object[]) =>
  fs.appendFileSync(file, records.map((r) => JSON.stringify(r) + '\n').join(''))

/** A chat of `engine` with a MessageDisplay hook, its journal watched as the driver attaches it. */
function chat(engine: Engine, id: string, place: { settingsDir: string; file: string }) {
  const page = new Page()
  const session = {
    id,
    engine,
    ws: page,
    userName: 'tester',
    tokenId: 'token',
    settingsDir: place.settingsDir,
    cwd: '/work',
    state: 'running',
    lastActivityAt: new Date(),
    sessionTitle: null,
    cliConversationId: null,
    pendingElicitations: new Map(),
  } as unknown as PtySession
  sessions.push(session)
  const source = { kind: 'user' as const, client: true as const }
  const declared = { MessageDisplay: [{ hooks: [{ type: 'command' as const, command: 'show' }] }] }
  const selected = selectEngineHooks(engine, declared, source)
  const mark = capabilitiesOf(engine)?.hookMark
  for (const hook of registerSessionHooks(id, selected.hooks, source).values()) {
    if (hookCapability(engine, hook.event).mode === 'bridge') hook.bridgeHook = true
    if (mark) hook[mark] = true
  }
  attachSessionJsonlWatcher(session, { cwd: '/work' }, 0, {
    recordCompactLink: vi.fn(),
    fixedTranscript: place.file,
    engine,
  })
  return { session, page, refused: selected.notices }
}
const inputs = () => dispatch.mock.calls.map((call) => call[2])
const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

beforeEach(() => dispatch.mockResolvedValue(ok))
afterEach(() => {
  for (const session of sessions.splice(0)) {
    session.jsonlWatcher?.stop()
    clearSession(session.id)
  }
  dispatch.mockReset()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe.each(['codex', 'antigravity'] as const)('%s: MessageDisplay', (engine) => {
  const make = rows[engine]

  it('sends displayContent separately from the stored answer and never forwards it to a later socket', async () => {
    const place = journal()
    write(place.file, make.user('p1', 'first question'))
    const { session, page } = chat(engine, `display-${engine}-result`, place)
    await vi.waitFor(() => expect(page.replayed()).toBe(true))
    const output = {
      ...ok,
      stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: 'MessageDisplay', displayContent: 'projected' } }),
    }
    dispatch.mockResolvedValueOnce(output)
    write(place.file, make.assistant('m1', 'stored answer'))
    const updates = (target: Page) => target.frames.filter((frame) => frame.type === 'jsonl:display')
    await vi.waitFor(() => expect(updates(page)).toHaveLength(1), { timeout: 4000 })
    expect(updates(page)[0]).toMatchObject({ sessionId: session.id, messageId: 'm1', displayContent: 'projected' })
    expect(page.received(false)).toContain('m1')
    expect(fs.readFileSync(place.file, 'utf8')).not.toContain('projected')
    const pending = Promise.withResolvers<typeof output>()
    dispatch.mockReturnValueOnce(pending.promise)
    write(place.file, make.assistant('m2', 'second answer'))
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2), { timeout: 4000 })
    const next = new Page()
    session.ws = next as never
    pending.resolve(output)
    await settle()
    expect(updates(next)).toEqual([])
    expect(updates(page)).toHaveLength(1)
  })

  it('runs once for a message the page receives live, and not again on restore or reconnect', async () => {
    const place = journal()
    // History written before this server run: a prompt and its answer.
    write(place.file, [...make.user('p0', 'earlier'), ...make.assistant('m0', 'An earlier answer')])
    const first = chat(engine, `display-${engine}-1`, place)
    expect(first.refused).toEqual([])
    await vi.waitFor(() => expect(first.page.replayed()).toBe(true))
    await settle()
    expect(first.page.received(true)).toContain('m0')
    expect(dispatch).not.toHaveBeenCalled()

    // The live turn: thinking and a tool-free answer.
    write(place.file, [...make.user('p1', 'question'), ...make.reasoning('r1')])
    write(place.file, make.assistant('m1', 'Here is the plan:\nstep one'))
    await vi.waitFor(() => expect(first.page.received(false)).toContain('m1'), { timeout: 4000 })
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1))
    expect(inputs()).toEqual([
      {
        hook_event_name: 'MessageDisplay',
        // The conversation the journal belongs to, as every Bridge-run hook receives it.
        session_id: 'thread',
        cwd: '/work',
        turn_id: 'p1',
        message_id: 'm1',
        index: 0,
        final: true,
        delta: 'Here is the plan:\nstep one',
      },
    ])

    // The page reconnects: a new socket, and the whole history replayed to it.
    const reconnected = new Page()
    first.session.ws = reconnected as never
    first.session.jsonlWatcher!.replayAll?.()
    await vi.waitFor(() => expect(reconnected.received(true)).toContain('m1'))
    // The journal is re-read after a rewrite (a navigation projection).
    first.session.jsonlWatcher!.historyRewritten?.()
    await settle()
    expect(dispatch).toHaveBeenCalledTimes(1)

    // The next message of the reconnected chat is live again.
    write(place.file, make.assistant('m2', 'Done.'))
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(inputs()[1]).toMatchObject({ message_id: 'm2', turn_id: 'p1', delta: 'Done.' })
    first.session.jsonlWatcher!.stop()

    // A new server run restores the chat from the same journal.
    const restored = chat(engine, `display-${engine}-2`, place)
    await vi.waitFor(() => expect(restored.page.received(true)).toEqual(expect.arrayContaining(['m0', 'm1', 'm2'])))
    await settle()
    expect(dispatch).toHaveBeenCalledTimes(2)
  })

  it('names the turn of the first message of a new session, whose prompt the page got with the journal', async () => {
    const place = journal()
    // A new session: the journal appears with its first prompt, the answer follows.
    write(place.file, make.user('p1', 'first question'))
    const fresh = chat(engine, `display-${engine}-new`, place)
    await vi.waitFor(() => expect(fresh.page.replayed()).toBe(true))
    expect(fresh.page.received(true)).toContain('p1')
    write(place.file, make.assistant('m1', 'The first answer'))
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledTimes(1), { timeout: 4000 })
    expect(inputs()[0]).toMatchObject({ turn_id: 'p1', message_id: 'm1', delta: 'The first answer' })
  })

  it('reports a record once by its id, and nothing for records that are not assistant text of the chat engine', () => {
    const { session } = chat(engine, `display-${engine}-3`, journal())
    const answer = make.assistant('m1', 'text')
    noteDisplayedMessages(session, [...make.reasoning('r1'), ...answer])
    noteDisplayedMessages(session, answer)
    noteDisplayedMessages(session, [
      {
        ...answer[0],
        uuid: 'side',
        message: { id: 'side', content: [{ type: 'text', text: 'x' }] },
        isSidechain: true,
      },
      {
        ...answer[0],
        uuid: 'other',
        message: { id: 'other', content: [{ type: 'text', text: 'x' }] },
        engine: 'claude',
      },
    ])
    expect(inputs()).toHaveLength(1)
    // No prompt was delivered live in this run: the call carries no turn_id.
    expect(inputs()[0]).not.toHaveProperty('turn_id')
  })
})

it('Claude: the CLI runs MessageDisplay itself, Bridge reports nothing from the journal', async () => {
  const place = journal()
  write(place.file, [{ type: 'user', uuid: 'c0', sessionId: 'thread', message: { role: 'user', content: 'hi' } }])
  const { page, refused } = chat('claude', 'display-claude', place)
  expect(refused).toEqual([])
  await vi.waitFor(() => expect(page.replayed()).toBe(true))
  write(place.file, [
    {
      type: 'assistant',
      uuid: 'c1',
      sessionId: 'thread',
      message: { id: 'c1', content: [{ type: 'text', text: 'hi' }] },
    },
  ])
  await vi.waitFor(() => expect(page.received(false)).toContain('c1'), { timeout: 4000 })
  await settle()
  expect(dispatch).not.toHaveBeenCalled()
})
