import { describe, expect, it } from 'vitest'
import { turnEndNotice } from '../chat-view.js'
import { attentionFor } from '@kamin/bridge-contracts/attention'

const claude = (text: string, error: string) => ({
  type: 'assistant',
  isApiErrorMessage: true,
  error,
  message: { content: [{ type: 'text', text }] },
})
const note = (text: string, error?: string) => ({ type: 'system', level: 'error', content: text, ...(error ? { error } : {}) })

describe('a turn an engine ended on an error', () => {
  it('Codex usage limit: its words, when it resets, and the model switch', () => {
    const text = 'You’ve hit your usage limit. Upgrade to Pro, or try again at Dec 20th, 2026 3:04 PM.'
    expect(turnEndNotice(note(text, 'rate_limit'))).toEqual({
      kind: 'rate_limit',
      text,
      resets: 'Dec 20th, 2026 3:04 PM',
      action: 'switch-model',
    })
  })

  it('Claude weekly limit: the reset it names, in both of its forms', () => {
    expect(turnEndNotice(claude("You've hit your weekly limit · resets 7am (UTC)", 'rate_limit'))).toMatchObject({
      resets: '7am (UTC)',
      action: 'switch-model',
    })
    const old = turnEndNotice(claude('Claude AI usage limit reached|1766214000', 'rate_limit'))!
    expect(old.text).toBe('Claude AI usage limit reached')
    expect(old.resets).toBe(new Date(1766214000 * 1000).toISOString())
  })

  it('Antigravity quota and sign-in: the reset after, and the sign-in action', () => {
    expect(turnEndNotice(note('Model quota exhausted. Your quota will reset after 4h12m.', 'rate_limit'))).toMatchObject({
      resets: '4h12m',
      action: 'switch-model',
    })
    expect(turnEndNotice(note('UNAUTHENTICATED: token expired', 'authentication_failed'))?.action).toBe('sign-in')
  })

  it('another error offers a retry; an unnamed reset is not invented', () => {
    expect(turnEndNotice(note('stream disconnected before completion'))).toEqual({
      kind: 'unknown',
      text: 'stream disconnected before completion',
      action: 'retry',
    })
  })

  it.each(['ENETUNREACH', 'EHOSTUNREACH', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND'])(
    'recognizes %s inside a provider failure without depending on an HTTP status', code => {
      const raw = 'Request failed: ' + code + ' proxy.example:3128'
      expect(turnEndNotice(note(raw))).toMatchObject({
        text: expect.stringMatching(/check.*proxy/i), details: raw, action: 'retry',
      })
      expect(turnEndNotice(note(raw, 'authentication_failed'))?.action).toBe('sign-in')
      expect(turnEndNotice(note(raw, 'rate_limit'))?.action).toBe('switch-model')
    },
  )

  it('leaves unrelated gateway responses alone', () => {
    const text = '502 Bad Gateway'
    expect(turnEndNotice(note(text, 'server_error'))).toEqual({ text, kind: 'server_error', action: 'retry' })
  })

  it('a failure the agent recovered from is not a turn end', () => {
    // Claude's retried API error, a warning, a failed tool result.
    expect(turnEndNotice({ type: 'system', subtype: 'api_error', level: 'error', content: 'overloaded' })).toBeNull()
    expect(turnEndNotice({ type: 'system', level: 'warning', content: 'slow' })).toBeNull()
    expect(
      turnEndNotice({ type: 'user', message: { content: [{ type: 'tool_result', is_error: true, content: 'x' }] } }),
    ).toBeNull()
  })
})

describe('what notifies the person', () => {
  it('a decision, a turn end, a lost session and a finished task the person started; nothing else', () => {
    expect(attentionFor({ kind: 'question' })).toBe('decision')
    expect(attentionFor({ kind: 'approval' })).toBe('decision')
    expect(attentionFor({ kind: 'turn-end', status: 'completed' })).toBe('turn-ended')
    expect(attentionFor({ kind: 'turn-end', status: 'failed' })).toBe('turn-ended')
    expect(attentionFor({ kind: 'session-lost' })).toBe('connection-lost')
    expect(attentionFor({ kind: 'connection-lost' })).toBe('connection-lost')
    expect(attentionFor({ kind: 'background-task', startedByPerson: true, finished: true })).toBe('task-finished')
    expect(attentionFor({ kind: 'background-task', startedByPerson: false, finished: true })).toBeNull()
    expect(attentionFor({ kind: 'turn-end', status: 'interrupted' })).toBeNull()
    for (const status of ['failed', 'denied', 'completed']) expect(attentionFor({ kind: 'tool-call', status })).toBeNull()
  })
})
