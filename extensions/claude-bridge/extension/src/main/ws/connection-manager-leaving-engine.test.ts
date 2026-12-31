// Another engine picked while the chat has no running one: refused, still starting,
// or lost. The pick goes out whatever becomes of the engine it leaves, and the page
// shows it until the server answers it.
import { expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

const REASON = 'ChatGPT is disabled by the administrator.'
const refusal = { type: 'session:error', error: REASON, fatal: true, retry: false }
const shown = { type: 'session:created', engine: 'codex', sessionId: 's-old', cliPending: true }
const moved = { type: 'session:restarted', engine: 'claude', sessionId: 's-new', model: 'haiku', historyKept: true, engineSwitch: {} }

/** A stored ChatGPT chat whose every dial reaches a server at once. */
async function stored() {
  const { m, internal, frames, socket } = manager({ engine: 'codex' })
  const { session } = internal
  const dials = vi.spyOn(session.link, 'connect').mockImplementation(() => {
    session.setState({ status: 'connecting' })
    const dialed = { ...socket }
    session.link.adopt(dialed)
    void session.start.begin(dialed)
  })
  const server = (frame: object) => session.dispatchMessage(frame)
  const starts = () => frames.filter((f) => f.type === 'session:resume')
  const picks = () => frames.filter((f) => f.type === 'session:switch-engine')
  const page = () => session.window.webContents.send.mock.calls
    .filter(([name]: [string]) => name === 'session-restarted').map(([, , data]: [string, string, object]) => data)
  m.connect()
  await vi.waitFor(() => expect(starts()).toHaveLength(1))
  expect(starts()[0]).not.toHaveProperty('startAsleep')
  return { m, session, frames, dials, server, starts, picks, page }
}
type Chat = Awaited<ReturnType<typeof stored>>

async function reopensAsleep({ starts }: Chat): Promise<void> {
  await vi.waitFor(() => expect(starts()).toHaveLength(2))
  expect(starts()[1]).toMatchObject({ startAsleep: true, engine: 'codex' })
}

/** The page keeps the picked engine until the server has moved the chat. */
function moves({ server, picks, page }: Chat): void {
  server(shown)
  expect(picks().at(-1)).toMatchObject({ engine: 'claude', model: 'haiku', requestId: expect.any(String) })
  expect(page().every((data: { leaving?: boolean }) => data.leaving)).toBe(true)
  server(moved)
  expect(page().at(-1)).toMatchObject({ engine: 'claude', sessionId: 's-new' })
  expect(page().at(-1)).not.toHaveProperty('leaving')
}

it('moves a chat picked for another engine after its own was refused', async () => {
  const chat = await stored()
  chat.server(refusal)
  chat.m.changeModel('haiku', 'claude')
  await reopensAsleep(chat)
  moves(chat)
  expect(chat.picks()).toHaveLength(1)
})

it('moves a chat picked for another engine before its own is refused', async () => {
  const chat = await stored()
  const refusing = chat.session.link.socket
  chat.m.changeModel('haiku', 'claude')
  // The start of the engine left is not waited for: what it ends with is not heard.
  await reopensAsleep(chat)
  expect(chat.session.link.socket).not.toBe(refusing)
  moves(chat)
  expect(chat.picks()).toHaveLength(1)
})

it.each([
  ['refusal', refusal],
  ['end', { type: 'session:exit', sessionId: 's-old', code: 1 }],
])('repeats the same pick when it crosses the %s of the engine it leaves', async (_name, end) => {
  const chat = await stored()
  chat.server(shown)
  const before = chat.page().length
  chat.m.changeModel('haiku', 'claude')
  expect(chat.picks()).toHaveLength(1)
  chat.server(end)
  await reopensAsleep(chat)
  expect(chat.page().slice(before)).toEqual([])
  chat.server(shown)
  expect(chat.picks()).toHaveLength(2)
  expect(chat.picks()[1]).toEqual(chat.picks()[0])
  chat.server(moved)
  expect(chat.page().at(-1)).toMatchObject({ engine: 'claude' })
})

it('says why the pick failed when a chat opened without its engine is refused too', async () => {
  const chat = await stored()
  chat.server(refusal)
  chat.m.changeModel('haiku', 'claude')
  await reopensAsleep(chat)
  chat.server(refusal)
  expect(chat.page().at(-1)).toEqual({ inPlace: true, engineNotice: `Could not switch the agent: ${REASON}` })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(chat.starts()).toHaveLength(2)
  // The next pick is not held by the failed one.
  chat.m.changeModel('haiku', 'claude')
  await vi.waitFor(() => expect(chat.starts()).toHaveLength(3))
  chat.server(shown)
  expect(chat.picks()).toHaveLength(1)
})

it('sends the pick before the messages that wait, each once', async () => {
  const chat = await stored()
  chat.m.submitText('it waited', 'waited')
  chat.m.changeModel('haiku', 'claude')
  await reopensAsleep(chat)
  chat.server(shown)
  const acts = chat.frames.filter((f) => /switch-engine|submitText/.test(String(f.type)))
  expect(acts.map((f) => f.type)).toEqual(['session:switch-engine', 'session:submitText'])
  expect(acts[1]).toMatchObject({ data: 'it waited', submissionId: 'waited' })
})

it('asks once more after a lost connection, and not at all when the chat has moved', async () => {
  for (const [engine, picks] of [['codex', 2], ['claude', 1]] as const) {
    const chat = await stored()
    chat.server(shown)
    chat.m.changeModel('haiku', 'claude')
    chat.session.link.adopt(null)
    chat.session.setState({ status: 'disconnected' })
    chat.m.connect()
    await reopensAsleep(chat)
    chat.server({ ...shown, engine })
    expect(chat.picks()).toHaveLength(picks)
    expect(new Set(chat.picks().map((f) => f.requestId)).size).toBe(1)
  }
})

it('does not take a refused action of the chat for the answer to the pick', async () => {
  const chat = await stored()
  chat.server(shown)
  chat.m.changeModel('haiku', 'claude')
  chat.server({ type: 'session:error', error: REASON, fatal: false })
  expect(chat.page().at(-1)).toEqual({ inPlace: true, engineNotice: REASON, leaving: true })
  chat.server(moved)
  expect(chat.page().at(-1)).toMatchObject({ engine: 'claude' })
})

const TAKEN = 'This chat was opened in another window, which now holds it. Choose Retry to continue it here.'
it.each([
  ['another window took', TAKEN, ({ session }: Chat) => session.link.host.closed(4003, 'taken', false)],
  ['the person disconnected', 'This chat is disconnected. Choose Reconnect to see the models.', ({ m }: Chat) => m.disconnect()],
])('looking at the models does not open a chat that %s; a pick does', async (_name, error, close) => {
  const chat = await stored()
  chat.server(shown)
  // The socket is gone before the chat is: nothing may be sent over it.
  chat.session.link.adopt(null)
  close(chat)
  expect(chat.m.requestEngineModels('claude', true, true)).toBe(false)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(chat.dials).toHaveBeenCalledTimes(1)
  const lists = chat.session.window.webContents.send.mock.calls.filter(([name]: [string]) => name === 'engine-models')
  expect(lists).toEqual([['engine-models', 'tab', { engine: 'claude', models: [], noReply: true, error }]])

  chat.m.changeModel('haiku', 'claude')
  await reopensAsleep(chat)
  chat.server(shown)
  expect(chat.picks()).toHaveLength(1)
  chat.server(moved)
  expect(chat.page().at(-1)).toMatchObject({ engine: 'claude', sessionId: 's-new' })
})

it('opens a chat whose engine was refused to look at the models, without that engine', async () => {
  const chat = await stored()
  chat.server(refusal)
  chat.session.link.adopt(null)
  expect(chat.m.requestEngineModels('claude', true, true)).toBe(false)
  await reopensAsleep(chat)
  chat.server(shown)
  expect(chat.frames).toContainEqual({ type: 'engine:models', engine: 'claude', preferences: true })
  expect(chat.picks()).toEqual([])
})
