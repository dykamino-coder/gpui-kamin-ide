import 'reflect-metadata'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { bindCodex } from './codex-bindings'
import { codexDriver } from './codex-launch'
import { choiceFile, loadCodexChoice } from './codex-choice'
import { sessions } from './session-registry'
import { restartWithSettings } from './session-restart'
import type { PtySession } from '../types/pty'
import { handleSessionChangeEffort } from './session-ws-settings-handlers'
import { CodexPlanOffer } from './codex-plan-offer'
import { TurnSender } from '../codex/turn-sender'
import { nextTurnContext } from './codex-session-context'
import { CodexInput } from './codex-input'
import { effortForResumeWithSelection } from './effort-selection'
import { codexChatCommand } from './codex-chat-commands'
const h = vi.hoisted(() => ({ dir: '', change: vi.fn(), marker: vi.fn(), frame: vi.fn() }))
vi.mock('../stats/database/lifecycle', async (orig) => ({
  ...(await orig<typeof import('../stats/database/lifecycle')>()),
  getDataDir: () => h.dir,
}))
vi.mock('./engine-drivers', () => ({ engineDriver: () => ({ changeSettings: h.change, resume: 'supported' }) }))
vi.mock('./session-manager', () => ({ getSession: (id: string) => sessions.get(id) }))
vi.mock('./session-wire', async (orig) => ({
  ...(await orig<typeof import('./session-wire')>()),
  sendFrameNow: h.frame,
}))
vi.mock('./model-switch-record', async (orig) => ({
  ...(await orig<typeof import('./model-switch-record')>()),
  recordInPlaceModelSwitch: h.marker,
}))
vi.mock('./deferred-settings', () => ({ deferSettings: () => false }))
vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => ({ models: { known: () => undefined } }) }))
vi.mock('./plan-approval', () => ({ askPlanApproval: async () => ({ action: 'accept' }) }))
let session: PtySession
const makeAgent = () => ({
  conversationId: () => 't',
  setModel: vi.fn(),
  setEffort: vi.fn(),
  collaboration: { selected: 'plan' },
  chooseCollaboration: vi.fn(() => true),
})
let agent: ReturnType<typeof makeAgent>
beforeEach(() => {
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'b1-'))
  session = { id: 's', cliConversationId: 't', settingsDir: h.dir, model: 'old', engine: 'codex', effort: 'high' } as PtySession
  sessions.set('s', session)
  agent = makeAgent()
  bindCodex(session, { agent, modelChanged: vi.fn() } as never)
  h.change.mockImplementation(codexDriver.changeSettings)
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sessions.clear()
  vi.useRealTimers()
  fs.rmSync(h.dir, { recursive: true, force: true })
})
function failRead(file: string) {
  const read = fs.readFileSync
  vi.spyOn(fs, 'readFileSync').mockImplementation(
    new Proxy(read, {
      apply(target, self, args) {
        if (args[0] === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
}
it('live selector: a failed edit must not leave a different live and per-thread choice without a frame', async () => {
  const file = path.join(h.dir, 'model-selection.json')
  fs.writeFileSync(file, '{"t":{"model":"old","at":"2026"}}')
  fs.writeFileSync(choiceFile(h.dir, 't'), '{"model":"old"}')
  failRead(file)
  await changeModel()
  expect(session.model).toBe('old')
  expect(loadCodexChoice(h.dir, 't')?.model).toBe('old')
  expect(agent.setModel).not.toHaveBeenCalled()
  expect(h.marker).not.toHaveBeenCalled()
})
it('accept plan shows a retryable storage error when Default exists', async () => {
  const say = vi.fn(),
    submit = vi.fn()
  const offer = new CodexPlanOffer(session, () => agent as never, { say, submit })
  fs.writeFileSync(choiceFile(h.dir, 't'), '{"collaborationMode":"plan"}')
  failRead(choiceFile(h.dir, 't'))
  offer.propose('turn', 'steps')
  offer.turnEnded('turn', 'completed')
  await new Promise((resolve) => setImmediate(resolve))
  expect(agent.chooseCollaboration).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()
  expect(say.mock.calls[0]?.[0]).toMatch(/disk|settings|retry/i)
})
const q = vi.hoisted(() => ({ receipt: vi.fn() }))
vi.mock('./submission-receipts', async (orig) => ({
  ...(await orig<typeof import('./submission-receipts')>()),
  submissionOriginal: () => undefined,
  publishSubmission: q.receipt,
}))
vi.mock('../hooks/bridge-lifecycle', async (orig) => ({
  ...(await orig<typeof import('../hooks/bridge-lifecycle')>()),
  runPromptSubmit: async () => null,
}))
it('post-accept storage failure cannot turn a successful RPC into uncertain delivery', async () => {
  vi.useFakeTimers()
  const choice = choiceFile(h.dir, 't')
  fs.writeFileSync(choice, '{"model":"old","collaborationMode":"plan"}')
  const emit = vi.fn(),
    accepted = vi.fn(),
    taken = vi.fn(),
    released = vi.fn()
  const rpc = {
    request: vi.fn(async (_method: string) => {
      failRead(choice)
      return { turn: { id: 'turn1', status: 'inProgress' } }
    }),
  }
  const sender = new TurnSender(
    { rpc } as never,
    { accepted } as never,
    { forTurn: () => ({ params: {}, taken: () => {} }) } as never,
    { emit } as never,
    () => 't',
  )
  Object.assign(agent, {
    model: 'old',
    reasoningEffort: 'high',
    send: (text: string, id: string, context: Parameters<TurnSender['deliver']>[2]) =>
      sender.deliver([{ type: 'text', text }], id, context),
  })
  const chat = {
    agent,
    session,
    thread: { leaveReplacedHost: async () => {} },
    turns: { open: false },
    navigation: { store: { remember: vi.fn() } },
    runtime: { account: { status: async () => ({ loggedIn: true }) } },
    turnContext: () => nextTurnContext(session, agent as never, {} as never, 'changed instructions'),
  }
  const input = new CodexInput(chat as never)
  await input['deliver']({
    createdAt: 0,
    id: 'msg1',
    text: 'hi',
    userText: 'hi',
    prepare: () => ({ text: 'hi', accepted: taken, released }),
  })
  vi.restoreAllMocks()
  expect(rpc.request.mock.calls[0]?.[0]).toBe('turn/start')
  expect(fs.readFileSync(choice, 'utf8')).toBe('{"model":"old","collaborationMode":"plan"}')
  expect({
    receipt: q.receipt.mock.calls[0]?.[1]?.state,
    events: emit.mock.calls.length,
    accepted: accepted.mock.calls.length,
    taken: taken.mock.calls.length,
    released: released.mock.calls.length,
  }).toEqual({ receipt: 'read', events: 1, accepted: 1, taken: 1, released: 0 })
  await vi.advanceTimersByTimeAsync(2000)
  expect(loadCodexChoice(h.dir, 't')?.context).toBeDefined()
  expect(rpc.request).toHaveBeenCalledTimes(1)
})
it('failed combined Claude restart must not leave a new effort for the next wake', async () => {
  session.engine = 'claude'
  const file = path.join(h.dir, 'model-selection.json')
  fs.writeFileSync(file, '{"t":{"model":"old","at":"2026"}}')
  failRead(file)
  await expect(
    restartWithSettings('s', { model: 'new', effort: 'low', reason: 'effort' }, {} as never, '', ''),
  ).rejects.toThrow('EIO')
  vi.restoreAllMocks()
  expect(sessions.get('s')).toBe(session)
  expect(effortForResumeWithSelection('t', { effort: 'high', timestamp: '2025-01-01' })).toBe('high')
})
it('/plan gives a retryable settings error even with a supported mode', async () => {
  fs.writeFileSync(choiceFile(h.dir, 't'), '{"model":"old"}')
  failRead(choiceFile(h.dir, 't'))
  const command = codexChatCommand('/plan hello')!
  const response = await command.run({ agent, session } as never, command.args, 'msg2')
  expect(agent.chooseCollaboration).not.toHaveBeenCalled()
  expect(response).toMatch(/disk|settings|retry/i)
})
const changeModel = () =>
  handleSessionChangeEffort({ authenticatedSessionId: 's', ws: {} } as never, {
    type: 'session:change-model',
    model: 'new',
  })

it('refuses a model edit before changing a pending notice that cannot be read', async () => {
  failRead(path.join(h.dir, 'model-switch-notes.json'))
  await changeModel()
  expect(agent.setModel).not.toHaveBeenCalled()
})

it('retries a failed marker without requesting the accepted model again', async () => {
  vi.useFakeTimers()
  h.marker.mockRejectedValueOnce(new Error('EIO'))
  await changeModel()
  expect(h.frame).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ type: 'session:model-changed', model: 'new' }),
  )
  await vi.advanceTimersByTimeAsync(2000)
  expect(h.marker).toHaveBeenCalledTimes(2)
  expect(agent.setModel).toHaveBeenCalledTimes(1)
})

it('a failed context write retries on fresh choices, never replays a turn', async () => {
  vi.useFakeTimers()
  const file = choiceFile(h.dir, 't')
  fs.writeFileSync(file, '{"model":"old"}')
  const context = nextTurnContext(
    session,
    Object.assign(agent, { model: 'old', reasoningEffort: 'high' }) as never,
    {} as never,
    'context',
  )
  vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => {
    throw new Error('EIO')
  })
  context!.delivered()
  fs.writeFileSync(file, '{"model":"later","collaborationMode":"plan"}')
  await vi.advanceTimersByTimeAsync(2000)
  expect(loadCodexChoice(h.dir, 't')).toMatchObject({
    model: 'later',
    collaborationMode: 'plan',
    context: expect.anything(),
  })
})

it('a failed shared model write retries without losing a newer choice for another chat', async () => {
  vi.useFakeTimers()
  const file = path.join(h.dir, 'model-selection.json')
  const rename = fs.renameSync
  vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === file) throw new Error('EIO')
    rename(from, to)
  })
  await changeModel()
  vi.restoreAllMocks()
  fs.writeFileSync(file, '{"another":{"model":"other"}}')
  await vi.advanceTimersByTimeAsync(2000)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ another: { model: 'other' }, t: { model: 'new' } })
  expect(agent.setModel).toHaveBeenCalledTimes(1)
})
