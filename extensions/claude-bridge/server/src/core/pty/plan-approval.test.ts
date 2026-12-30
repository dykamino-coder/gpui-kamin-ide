import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { planFileCall } from './claude-plan-file'
import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { sendToClient } from './session-io'
import { notePlanMode, settlePlanApproval } from './plan-approval'
import { answerNativePlanApproval, endNativePlanApproval } from './claude-plan-approval'
import { runPlanModeTool } from './plan-mode-gateway'
import type { HookInputPayload } from '../hooks/types'

vi.mock('./session-io', () => ({ sendToClient: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('./claude-permissions', () => ({
  isClaudeMode: (mode: unknown) =>
    ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode as string),
  launchedClaudeMode: () => undefined,
  noteClaudeModeSet: vi.fn(),
  nativeClaudePermissions: vi.fn(),
}))

const sent = () => vi.mocked(sendToClient).mock.calls.map(([, msg]) => msg as { type: string; requestId?: string })
const claude = () => ({ id: 's', ws: {}, pendingElicitations: new Map() }) as unknown as PtySession
const exitPlan = (plan = 'Write the agreed file.') =>
  ({
    hook_event_name: 'PermissionRequest',
    tool_name: 'ExitPlanMode',
    tool_input: { plan },
  }) as unknown as HookInputPayload
const card = (session: PtySession) => session.pendingElicitations.values().next().value!

beforeEach(() => vi.mocked(sendToClient).mockClear())

it("puts Claude's native plan approval into the chat and returns to the mode before Plan", async () => {
  const session = claude()
  notePlanMode(session, 'bypassPermissions', 'plan')
  const answer = answerNativePlanApproval(session, exitPlan(), new AbortController().signal)
  expect(sent()).toContainEqual(
    expect.objectContaining({
      type: 'elicitation:request',
      toolName: 'ExitPlanMode',
      message: 'Write the agreed file.',
    }),
  )
  card(session).resolve({ action: 'accept' })
  expect(await answer).toEqual({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: {
        behavior: 'allow',
        updatedInput: { plan: 'Write the agreed file.' },
        updatedPermissions: [{ type: 'setMode', mode: 'bypassPermissions', destination: 'session' }],
      },
    },
  })
  expect(session.pendingElicitations.size).toBe(0)
})

it('shows the file written by this chat when the CLI sends no plan text, without changing the approval', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', dir)
  try {
    const transcript = path.join(dir, 'chat.jsonl')
    const file = path.join(dir, 'plans', 'example.md')
    const name = (planFilePath: string) =>
      fs.appendFileSync(
        transcript,
        JSON.stringify({ type: 'attachment', attachment: { type: 'plan_mode', planFilePath } }) + '\n',
      )
    name(file)
    const session = Object.assign(claude(), { inputCount: 1, jsonlWatcher: { getFilePath: () => transcript } })
    const write = () => planFileCall(session, 'Write', { file_path: file, content: '# Draft' })
    const show = async (chat: PtySession, expected: string, input = {}) => {
      vi.mocked(sendToClient).mockClear()
      const payload = {
        session_id: chat.id,
        hook_event_name: 'PermissionRequest',
        tool_name: 'ExitPlanMode',
        tool_input: input,
      }
      const pending = answerNativePlanApproval(chat, payload as HookInputPayload, new AbortController().signal)
      expect(sent()).toContainEqual(expect.objectContaining({ type: 'elicitation:request', message: expected }))
      card(chat).resolve({ action: 'accept' })
      expect(await pending).toMatchObject({ hookSpecificOutput: { decision: { updatedInput: input } } })
    }
    write()
    planFileCall(session, 'Edit', { file_path: file, old_string: 'Draft', new_string: 'Final' })
    planFileCall(session, 'Write', { file_path: file.replace('.md', '-agent-b.md'), content: 'Other' })
    const missing = 'Claude wants to exit plan mode.'
    await show(claude(), missing)
    await show(session, '# Final')
    await show(session, missing)
    write()
    await show(session, 'Inline', { plan: 'Inline' })
    write()
    fs.writeFileSync(file, 'Changed elsewhere')
    await show(session, missing)
    write()
    endNativePlanApproval(session)
    await show(session, missing)
    write()
    session.inputCount++
    await show(session, missing)
    write()
    name(path.join(dir, 'plans', 'next.md'))
    await show(session, missing)
  } finally {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

// Claude Code ignores a hook's allow for a tool that needs the person (ExitPlanMode)
// unless the answer carries the tool input: its own dialog then stays open and the
// chat's approval changes nothing (live 1.0.165). The input goes back unchanged,
// also when the model sent none (the plan lives in a file).
it('a chat approval answers the CLI with the tool input, even an empty one', async () => {
  const session = claude()
  const payload = { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode', tool_input: {} }
  const answer = answerNativePlanApproval(session, payload as unknown as HookInputPayload, new AbortController().signal)
  card(session).resolve({ action: 'accept' })
  expect(await answer).toMatchObject({
    hookSpecificOutput: { decision: { behavior: 'allow', updatedInput: {} } },
  })
  const missing = { hook_event_name: 'PermissionRequest', tool_name: 'ExitPlanMode' }
  const second = answerNativePlanApproval(session, missing as unknown as HookInputPayload, new AbortController().signal)
  expect(settlePlanApproval(session, { action: 'accept', content: { mode: 'acceptEdits' } })).toBe(true)
  expect(await second).toMatchObject({
    hookSpecificOutput: { decision: { behavior: 'allow', updatedInput: {} } },
  })
})

it('a rejected plan keeps Claude in Plan', async () => {
  const session = claude()
  const answer = answerNativePlanApproval(session, exitPlan(), new AbortController().signal)
  card(session).resolve({ action: 'deny' })
  expect(await answer).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
})

it('a mode picked in the menu while the plan waits approves it with that mode', async () => {
  const session = claude()
  notePlanMode(session, 'default', 'plan')
  const answer = answerNativePlanApproval(session, exitPlan(), new AbortController().signal)
  expect(settlePlanApproval(session, { action: 'accept', content: { mode: 'acceptEdits' } })).toBe(true)
  expect(await answer).toMatchObject({
    hookSpecificOutput: {
      decision: {
        behavior: 'allow',
        updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      },
    },
  })
})

it('a plan answered in the Console leaves the chat: the card is withdrawn', async () => {
  const session = claude()
  const abort = new AbortController()
  const answer = answerNativePlanApproval(session, exitPlan(), abort.signal)
  const { requestId } = sent().find((msg) => msg.type === 'elicitation:request')!
  abort.abort(new Error('answered in the Console'))
  expect(await answer).toBeUndefined()
  expect(sent()).toContainEqual({ type: 'elicitation:resolved', requestId })
  expect(session.pendingElicitations.size).toBe(0)
})

it('leaving Plan elsewhere, or the end of the turn, withdraws a plan still on screen', async () => {
  const session = claude()
  void answerNativePlanApproval(session, exitPlan(), new AbortController().signal)
  notePlanMode(session, 'plan', 'default')
  expect(session.pendingElicitations.size).toBe(0)
  expect(sent().map((msg) => msg.type)).toContain('elicitation:resolved')
  void answerNativePlanApproval(session, exitPlan(), new AbortController().signal)
  endNativePlanApproval(session)
  expect(session.pendingElicitations.size).toBe(0)
})

it('a new plan replaces one the CLI no longer waits for', async () => {
  const session = claude()
  const first = answerNativePlanApproval(session, exitPlan('first'), new AbortController().signal)
  void answerNativePlanApproval(session, exitPlan('second'), new AbortController().signal)
  expect((await first) as object).toMatchObject({ hookSpecificOutput: { decision: { behavior: 'deny' } } })
  expect([...session.pendingElicitations.values()].map((request) => request.message)).toEqual(['second'])
})

it.each(['antigravity', 'codex'] as const)(
  'late Claude hooks cannot replace or dismiss the %s plan',
  async (engine) => {
    const session = claude()
    session.engine = engine
    session.launchConfig = { permissionMode: 'plan' } as PtySession['launchConfig']
    const driver = { planModeGateway: vi.fn() } as unknown as EngineDriver
    const abort = new AbortController()
    const pending = runPlanModeTool(session, driver, 'ExitPlanMode', { plan: 'Gateway' }, abort.signal)
    const original = card(session)
    expect(original.message).toBe('Gateway')
    endNativePlanApproval(session)
    expect(card(session)).toBe(original)
    const late = answerNativePlanApproval(session, exitPlan(), abort.signal)
    expect(session.pendingElicitations.size).toBe(1)
    expect(card(session)).toBe(original)
    abort.abort()
    await expect(late).resolves.toBeUndefined()
    expect((await pending).isError).toBe(true)
    expect(session.pendingElicitations.size).toBe(0)
    expect(driver.planModeGateway).not.toHaveBeenCalled()
  },
)

it('a gateway plan approval also returns to the mode before Plan', async () => {
  const session = {
    id: 'g',
    cliConversationId: 'a',
    launchConfig: { permissionMode: 'auto' },
    permissionModes: ['default', 'acceptEdits', 'auto', 'plan'],
    pendingElicitations: new Map(),
  } as unknown as PtySession
  const change = vi.fn(async (s: PtySession, mode: string) => {
    s.launchConfig!.permissionMode = mode
  })
  const driver = { planModeGateway: change } as unknown as EngineDriver
  await runPlanModeTool(session, driver, 'EnterPlanMode', {}, new AbortController().signal)
  const pending = runPlanModeTool(session, driver, 'ExitPlanMode', { plan: 'Write.' }, new AbortController().signal)
  card(session).resolve({ action: 'accept' })
  expect((await pending).isError).toBeUndefined()
  expect(change.mock.calls.map(([, mode]) => mode)).toEqual(['plan', 'auto'])
})
