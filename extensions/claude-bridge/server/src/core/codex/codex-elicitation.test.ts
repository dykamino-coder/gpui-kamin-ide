import { describe, expect, it, vi } from 'vitest'
import { FakeCodexProcess, flush } from './fixtures/fake-process'
import { CodexHost, type ThreadSink } from './codex-host'
import { CodexElicitations, elicitationQuestion, type AskChat } from './codex-elicitation'
import type { ElicitationResult } from '../types/elicitation'

// An MCP server ChatGPT runs asked the person a question; Bridge declined it
// at once instead of showing it (found 10.12). It goes on the chat's card.

const form = {
  threadId: 't',
  turnId: 'u',
  serverName: 'deploy',
  mode: 'form',
  _meta: null,
  message: 'Which environment?',
  requestedSchema: { type: 'object', properties: { env: { type: 'string', enum: ['staging', 'prod'] } } },
}

function chat() {
  const asked: Array<{ question: unknown; signal: AbortSignal; answer: (r: ElicitationResult) => void }> = []
  const ask: AskChat = (question, signal) =>
    new Promise((resolve, reject) => {
      asked.push({ question, signal, answer: resolve })
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  return { ask, asked }
}

function hostWith(elicitations: CodexElicitations) {
  const proc = new FakeCodexProcess()
  const host = new CodexHost(proc)
  const sink: ThreadSink = {
    onNotification: (method, params) => {
      if (method === 'serverRequest/resolved') elicitations.resolved(params)
    },
    onGap: () => {},
    onExit: () => {},
    onElicitation: (params, id) => elicitations.answer(params, id),
  }
  host.attach('t', sink)
  return proc
}

describe("ChatGPT's MCP question goes on the chat's card", () => {
  it("the card's answer is codex's answer", async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send({ id: 7, method: 'mcpServer/elicitation/request', params: form })
    await flush()
    expect(asked.map((a) => a.question)).toEqual([
      { message: 'deploy: Which environment?', requestedSchema: form.requestedSchema },
    ])
    asked[0]!.answer({ action: 'accept', content: { env: 'staging' } })
    await vi.waitFor(() =>
      expect(proc.replies()).toContainEqual({
        id: 7,
        result: { action: 'accept', content: { env: 'staging' }, _meta: null },
      }),
    )
  })

  it('Deny declines and Dismiss cancels', async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send(
      { id: 1, method: 'mcpServer/elicitation/request', params: form },
      { id: 2, method: 'mcpServer/elicitation/request', params: form },
    )
    await flush()
    asked[0]!.answer({ action: 'deny' })
    asked[1]!.answer({ action: 'dismiss' })
    await vi.waitFor(() => expect(proc.replies()).toHaveLength(2))
    const byId = Object.fromEntries(proc.replies().map((r) => [r.id, (r as { result: unknown }).result]))
    expect(byId[1]).toEqual({ action: 'decline', content: null, _meta: null })
    expect(byId[2]).toEqual({ action: 'cancel', content: null, _meta: null })
  })

  it('codex resolving the request withdraws the card', async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send({ id: 9, method: 'mcpServer/elicitation/request', params: form })
    await flush()
    proc.notify('serverRequest/resolved', { threadId: 't', requestId: 9 })
    await flush()
    expect(asked[0]!.signal.aborted).toBe(true)
  })

  it('a thread without a card, and a device verification, are still declined', async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send(
      { id: 1, method: 'mcpServer/elicitation/request', params: { ...form, threadId: 'other' } },
      { id: 2, method: 'mcpServer/elicitation/request', params: { ...form, mode: 'openai/userVerification' } },
    )
    await flush()
    await flush()
    expect(asked).toEqual([])
    expect(proc.replies()).toEqual(
      expect.arrayContaining([
        { id: 1, result: { action: 'decline', content: null, _meta: null } },
        { id: 2, result: { action: 'decline', content: null, _meta: null } },
      ]),
    )
  })
})

describe('elicitationQuestion', () => {
  it('shows the link of a URL request; accepting sends no content', async () => {
    expect(elicitationQuestion({ mode: 'url', message: 'Sign in', url: 'https://example.test/a' })).toEqual({
      message: 'Sign in\nhttps://example.test/a',
      url: true,
    })
    const { ask, asked } = chat()
    const pending = new CodexElicitations(ask).answer({ mode: 'url', message: 'Sign in', url: 'https://x.test' }, 1)!
    asked[0]!.answer({ action: 'accept', content: { response: '' } })
    expect(await pending).toEqual({ action: 'accept', content: null, _meta: null })
  })

  it('a closed thread withdraws its open cards', async () => {
    const { ask, asked } = chat()
    const open = new CodexElicitations(ask)
    const pending = open.answer(form, 3)!
    open.close()
    expect(asked[0]!.signal.aborted).toBe(true)
    expect(await pending).toEqual({ action: 'cancel', content: null, _meta: null })
  })
})
