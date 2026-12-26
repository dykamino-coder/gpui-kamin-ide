import { describe, expect, it, vi } from 'vitest'
import { FakeCodexProcess, flush } from './fixtures/fake-process'
import { CodexHost } from './codex-host'
import type { ThreadSink } from './codex-host-contracts'
import { CodexElicitations, elicitationRequest, type AskChat } from './codex-elicitation'
import type { McpElicitationAnswer } from '../types/elicitation'

// An MCP server ChatGPT runs asked the person a question; Bridge declined it
// at once instead of showing it (found 10.12). It goes to the chat, and the
// chat's answer (a hook's or the card's, pty/mcp-elicitation.ts) is codex's.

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
  const asked: Array<{ request: unknown; signal: AbortSignal; answer: (r: McpElicitationAnswer) => void }> = []
  const ask: AskChat = (request, signal) =>
    new Promise((resolve, reject) => {
      asked.push({ request, signal, answer: resolve })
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

describe("ChatGPT's MCP question goes to the chat", () => {
  it("the chat's answer is codex's answer, asked with the server's name for the hooks and the card", async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send({ id: 7, method: 'mcpServer/elicitation/request', params: { ...form, elicitationId: 'e-1' } })
    await flush()
    expect(asked.map((a) => a.request)).toEqual([
      {
        serverName: 'deploy',
        from: 'deploy',
        mode: 'form',
        message: 'Which environment?',
        elicitationId: 'e-1',
        requestedSchema: form.requestedSchema,
      },
    ])
    asked[0]!.answer({ action: 'accept', content: { env: 'staging' } })
    await vi.waitFor(() =>
      expect(proc.replies()).toContainEqual({
        id: 7,
        result: { action: 'accept', content: { env: 'staging' }, _meta: null },
      }),
    )
  })

  it('a decline and a cancel reach codex as they are, without content', async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send(
      { id: 1, method: 'mcpServer/elicitation/request', params: form },
      { id: 2, method: 'mcpServer/elicitation/request', params: form },
    )
    await flush()
    asked[0]!.answer({ action: 'decline' })
    asked[1]!.answer({ action: 'cancel' })
    await vi.waitFor(() => expect(proc.replies()).toHaveLength(2))
    const byId = Object.fromEntries(proc.replies().map((r) => [r.id, (r as { result: unknown }).result]))
    expect(byId[1]).toEqual({ action: 'decline', content: null, _meta: null })
    expect(byId[2]).toEqual({ action: 'cancel', content: null, _meta: null })
  })

  it('a request id that is still open is asked once and gets the one answer', async () => {
    const { ask, asked } = chat()
    const open = new CodexElicitations(ask)
    const first = open.answer(form, 4)!
    const again = open.answer(form, 4)!
    expect(asked).toHaveLength(1)
    asked[0]!.answer({ action: 'accept', content: { env: 'prod' } })
    const reply = { action: 'accept', content: { env: 'prod' }, _meta: null }
    expect(await first).toEqual(reply)
    expect(await again).toEqual(reply)
    // Answered: the id is free, and a later request with it is a new question.
    void open.answer(form, 4)
    expect(asked).toHaveLength(2)
  })

  it('codex resolving the request withdraws the question', async () => {
    const { ask, asked } = chat()
    const proc = hostWith(new CodexElicitations(ask))
    proc.send({ id: 9, method: 'mcpServer/elicitation/request', params: form })
    await flush()
    proc.notify('serverRequest/resolved', { threadId: 't', requestId: 9 })
    await flush()
    expect(asked[0]!.signal.aborted).toBe(true)
  })

  it('a thread without a chat, and a device verification, are still declined', async () => {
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

describe('elicitationRequest', () => {
  it('a URL request keeps its link; accepting sends no content', async () => {
    expect(elicitationRequest({ mode: 'url', message: 'Sign in', url: 'https://example.test/a' })).toEqual({
      serverName: '',
      mode: 'url',
      message: 'Sign in',
      url: 'https://example.test/a',
    })
    const { ask, asked } = chat()
    const pending = new CodexElicitations(ask).answer({ mode: 'url', message: 'Sign in', url: 'https://x.test' }, 1)!
    asked[0]!.answer({ action: 'accept', content: { response: '' } })
    expect(await pending).toEqual({ action: 'accept', content: null, _meta: null })
  })

  it('a closed thread withdraws its open questions', async () => {
    const { ask, asked } = chat()
    const open = new CodexElicitations(ask)
    const pending = open.answer(form, 3)!
    open.close()
    expect(asked[0]!.signal.aborted).toBe(true)
    expect(await pending).toEqual({ action: 'cancel', content: null, _meta: null })
  })
})
