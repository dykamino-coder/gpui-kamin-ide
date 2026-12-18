import { testDirectorySync } from '../../../test-support/test-directory.mts'
import { expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from '../pty/antigravity-transcript'
import {
  childToolDecision,
  interruptChildren,
  observeAntigravitySubagents,
  observeAntigravityChild,
} from './antigravity-subagent-hooks'
import { runObservedLifecycle } from './bridge-lifecycle'
vi.mock('./bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn() }))

it('allows replies only from a verified live child to its own parent and fences interrupted calls', () => {
  const session = {} as PtySession
  const dir = fs.realpathSync(testDirectorySync(path.join(os.tmpdir(), 'agy-parent-')))
  try {
    const journal = (id: string) => path.join(dir, 'brain', id, '.system_generated/logs/transcript_full.jsonl')
    const nativeId = randomUUID()
    const child = randomUUID()
    const owner = { nativeId, transcript: { input: journal(nativeId) } }
    const toolCall = { id: 'qa', name: 'invoke_subagent', args: { Role: 'QA', Prompt: 'Check', TypeName: 'qa' } }
    const payload = { conversationId: nativeId, toolCall }
    const result = 'Created the following subagent:\n' + JSON.stringify({ conversationId: child })
    const call = { name: 'send_message', args: { Recipient: nativeId, Message: 'ready' } }
    const check = () => childToolDecision(session, owner, child, call)
    observeAntigravitySubagents(session, 'PreToolUse', payload, { decision: 'auto_approve' })
    observeAntigravitySubagents(session, 'PostToolUse', { ...payload, result }, {})
    expect(check()).toBeUndefined()
    fs.mkdirSync(path.dirname(journal(child)), { recursive: true })
    const sender = (id: string) => {
      const content = '<SYSTEM_MESSAGE>\n[Message] timestamp=1 sender=' + id + ' priority=1'
      fs.writeFileSync(journal(child), JSON.stringify({ type: 'SYSTEM_MESSAGE', source: 'SYSTEM', content }) + '\n')
    }
    sender(randomUUID())
    expect(check()).toBeUndefined()
    sender(nativeId)
    expect(childToolDecision({} as PtySession, owner, child, call)).toBeUndefined()
    call.args.Recipient = randomUUID()
    expect(check()).toBeUndefined()
    call.args.Recipient = nativeId
    Object.assign(session, { launchConfig: { permissionMode: 'plan' } })
    expect(check()).toBeUndefined()
    delete session.launchConfig
    const stopped = vi.fn()
    interruptChildren(session, { nativeId: randomUUID(), transcript: { childStopped: stopped } })
    expect(check()?.decision).toBe('auto_approve')
    interruptChildren(session, { nativeId, transcript: { childStopped: stopped } })
    expect(stopped).toHaveBeenCalledExactlyOnceWith(child, 'stopped')
    expect(check()?.decision).toBe('deny')
    expect(childToolDecision(session, owner, child, toolCall)?.decision).toBe('deny')
    expect(childToolDecision(session, owner, nativeId, toolCall)).toBeUndefined()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

it.each(['NO_TOOL_CALL', 'USER_CANCELED', 'ERROR'])(
  'tracks the child through %s without completing its parent',
  (reason) => {
    vi.clearAllMocks()
    const session = {} as PtySession
    const dir = testDirectorySync(path.join(os.tmpdir(), 'agy-event-'))
    try {
      const input = path.join(dir, 'input'),
        output = path.join(dir, 'out')
      const nativeId = randomUUID(),
        child = randomUUID()
      const toolCall = {
        id: 'call01',
        name: 'invoke_subagent',
        args: { Role: 'Reviewer', Prompt: 'Review', TypeName: 'reviewer' },
      }
      const result = 'Created the following subagent:\n{\n  "conversationId":  "' + child + '"\n}'
      const native = { conversationId: nativeId, toolCall, result }
      const owner = { nativeId, transcript: new AntigravityTranscript(input, output, nativeId, () => {}) }
      const pre = (decision: string) => observeAntigravitySubagents(session, 'PreToolUse', native, { decision })
      const post = () => observeAntigravitySubagents(session, 'PostToolUse', native, {})
      pre('deny')
      post()
      expect(runObservedLifecycle).not.toHaveBeenCalled()
      pre('auto_approve')
      pre('auto_approve')
      post()
      post()
      const stop = { conversationId: child, terminationReason: reason, fullyIdle: reason === 'NO_TOOL_CALL' }
      observeAntigravityChild(session, { ...stop, conversationId: nativeId }, owner, 'Stop')
      observeAntigravityChild(session, { ...stop, conversationId: randomUUID() }, owner, 'Stop')
      observeAntigravityChild(session, { conversationId: child, fullyIdle: false }, owner, 'Stop')
      observeAntigravityChild({} as PtySession, stop, owner, 'Stop')
      expect(runObservedLifecycle).toHaveBeenCalledTimes(1)
      fs.writeFileSync(
        input,
        [
          { type: 'PLANNER_RESPONSE', step_index: 0, tool_calls: [toolCall] },
          { type: 'GENERIC', step_index: 1, content: result },
        ]
          .map((row) => JSON.stringify({ ...row, status: 'DONE' }) + '\n')
          .join(''),
      )
      observeAntigravityChild(session, stop, owner, 'Stop')
      observeAntigravityChild(session, stop, owner, 'Stop')
      expect(runObservedLifecycle).toHaveBeenCalledTimes(2)
      expect(runObservedLifecycle).toHaveBeenLastCalledWith(session, {
        event: 'SubagentStop',
        agentId: 'call01',
        agentType: 'reviewer',
      })
      new AntigravityTranscript(input, output, nativeId, () => {}).drain()
      const rows = fs
        .readFileSync(output, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
      expect(rows).toHaveLength(3)
      expect(rows[1].message.content[0]).toMatchObject({ type: 'tool_result', asyncAgentId: child })
      expect(rows[2]).toMatchObject({
        type: 'system',
        subtype: 'task_notification',
        task_id: child,
        status: reason === 'ERROR' ? 'failed' : reason === 'USER_CANCELED' ? 'stopped' : 'completed',
      })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)

it('ends a running child at the user Stop as stopped, and its later idle Stop attributes no result', () => {
  // Live (Antigravity): Stop while a child ran. agy denied the child's next call
  // ("Parent turn interrupted") and kept the subagent ALIVE; the chat showed the
  // child running for about 90 s and then done, with its result.
  vi.clearAllMocks()
  const session = { engine: 'antigravity' } as PtySession
  const dir = testDirectorySync(path.join(os.tmpdir(), 'agy-stop-'))
  try {
    const nativeId = randomUUID(),
      child = randomUUID(),
      late = randomUUID()
    const owner = {
      nativeId,
      transcript: new AntigravityTranscript(path.join(dir, 'in'), path.join(dir, 'out'), nativeId, () => {}),
    }
    const stopped = vi.spyOn(owner.transcript, 'childStopped').mockImplementation(() => {})
    const spawn = (id: string, created: string) => {
      const toolCall = { id, name: 'invoke_subagent', args: { Role: 'Story', Prompt: 'Write', TypeName: 'debugger' } }
      const native = {
        conversationId: nativeId,
        toolCall,
        result: 'Created the following subagent:\n' + JSON.stringify({ conversationId: created }),
      }
      observeAntigravitySubagents(session, 'PreToolUse', native, { decision: 'auto_approve' })
      return native
    }
    observeAntigravitySubagents(session, 'PostToolUse', spawn('call-g', child), {})
    observeAntigravityChild(session, { conversationId: child }, owner, 'PreInvocation')
    const queued = spawn('call-h', late)
    interruptChildren(session, owner)
    // Ended at once: one stop record, one SubagentStop, nothing running.
    expect(stopped).toHaveBeenCalledExactlyOnceWith(child, 'stopped')
    expect(runObservedLifecycle).toHaveBeenCalledWith(session, {
      event: 'SubagentStop',
      agentId: 'call-g',
      agentType: 'debugger',
    })
    const send = { name: 'send_message', args: { Recipient: nativeId, Message: 'G-DONE' } }
    expect(childToolDecision(session, owner, child, send)).toEqual({
      decision: 'deny',
      reason: 'Parent turn interrupted',
    })
    // The child keeps working and goes idle later: no completion, no idle report.
    observeAntigravityChild(
      session,
      { conversationId: child, terminationReason: 'NO_TOOL_CALL', fullyIdle: true },
      owner,
      'Stop',
    )
    expect(stopped).toHaveBeenCalledTimes(1)
    expect(runObservedLifecycle).not.toHaveBeenCalledWith(session, expect.objectContaining({ event: 'TeammateIdle' }))
    // A child agy created after the Stop ends at its first event.
    observeAntigravitySubagents(session, 'PostToolUse', queued, {})
    observeAntigravityChild(session, { conversationId: late }, owner, 'PreInvocation')
    expect(stopped).toHaveBeenLastCalledWith(late, 'stopped')
    expect(stopped).toHaveBeenCalledTimes(2)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
