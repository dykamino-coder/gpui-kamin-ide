import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The other engines' turns written into a codex thread as history items, with
// no turn run, by the session that has just opened the thread — the one it
// resumed, or the one it started for a chat codex joins.

const holder = vi.hoisted(() => ({ host: null as unknown }))
vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => ({ host: async () => holder.host }) }))

import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { CodexHost, CodexHostRegistry } from '../codex/codex-host'
import { JsonRpcTimeoutError } from '../codex/jsonrpc'
import { FakeCodexProcess } from '../codex/fixtures/fake-process'
import { CodexEventNormalizer } from '../codex/normalize'
import { opensToWrite } from '../conversation/continuation'
import { portableTurns } from '../conversation/portable-turns'
import type { LogItem } from '../conversation/unified-log'
import { codexContinuation, codexItems } from './codex-continuation'
import { withContextBlock } from '../engine/handoff'

const entry = (uuid: string, type: 'user' | 'assistant', content: string | ContentBlock[], extra = {}) =>
  ({ type, uuid, parentUuid: null, message: { role: type, content }, ...extra }) as JsonlEntry

/** A conversation as the unified log holds it after Claude and Gemini turns. */
function conversation(): LogItem[] {
  const entries: JsonlEntry[] = [
    entry('u1', 'user', withContextBlock('Read the notes.', '<bridge-context>\nhidden history\n</bridge-context>')),
    entry('a0', 'assistant', [{ type: 'thinking', thinking: 'Claude reasoning, signed for Claude' }]),
    entry('a1', 'assistant', [
      { type: 'text', text: 'Reading.' },
      { type: 'tool_use', id: 'toolu_1', name: 'mcp__user-tools__Read', input: { file_path: '/w/notes.md' } },
    ]),
    entry('u2', 'user', [{ type: 'tool_result', tool_use_id: 'toolu_1', content: [{ type: 'text', text: 'FALCON' }] }]),
    entry('a2', 'assistant', 'The notes say FALCON.'),
    entry('g1', 'assistant', [{ type: 'tool_use', id: 'step:4', name: 'view_file', input: { AbsolutePath: '/w/a' } }], {
      engine: 'antigravity',
    }),
    entry('g2', 'user', [{ type: 'tool_result', tool_use_id: 'step:4', content: 'alpha' }], { engine: 'antigravity' }),
    entry('g3', 'assistant', [{ type: 'tool_use', id: 'step:9', name: 'mcp_bridge_Bash', input: { command: 'ls' } }]),
  ]
  return entries.map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
}

function setup(extra: Record<string, (p: any) => unknown> = {}, canInject = true) {
  const proc = new FakeCodexProcess({
    'thread/start': () => ({ thread: { id: 'seeded-1', model: 'gpt-6', cwd: '/s', path: null }, model: 'gpt-6' }),
    'thread/resume': (p) => ({ thread: { id: p.threadId, model: 'gpt-6', cwd: '/s', path: null }, model: 'gpt-6' }),
    ...(canInject ? { 'thread/inject_items': () => ({}) } : {}),
    'thread/read': () => ({ thread: { path: null } }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
    ...extra,
  })
  const host = new CodexHost(proc)
  holder.host = host
  return { proc, host }
}

const target = { engine: 'codex' as const, nativeId: 'thread-1', settingsDir: '/s', model: 'gpt-6' }
const context = { conversationId: 'c', log: '' }

it.each([false, true])('retains tool result error=%s in the native output, including images', (isError) => {
  const rows = [
    entry('call', 'assistant', [{ type: 'tool_use', id: 't', name: 'mcp__bridge__Read', input: {} }]),
    entry('result', 'user', [
      {
        type: 'tool_result',
        tool_use_id: 't',
        is_error: isError,
        content: [
          { type: 'text', text: ' literal failure \n' },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
        ],
      },
    ]),
  ].map((entry, offset) => ({ entry, offset, end: offset + 1 }))
  const result = codexItems(rows).find((item) => item.type === 'function_call_output')!
  expect(JSON.stringify(result)).toContain('literal failure')
  expect(JSON.stringify(result)).toContain('aGVsbG8=')
  expect(JSON.stringify(result).includes('[tool result error]')).toBe(isError)
})

describe('codex thread history of the other engines turns', () => {
  beforeEach(() => {
    holder.host = null
  })

  it('gives codex the conversation as its own items: messages, gateway calls under its names, full results', () => {
    expect(codexItems(conversation())).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Read the notes.' }] },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Reading.' }] },
      // As codex records its own MCP calls: the server's namespace, the tool's name.
      {
        type: 'function_call',
        namespace: 'mcp__bridge',
        name: 'Read',
        arguments: '{"file_path":"/w/notes.md"}',
        call_id: 'toolu_1',
      },
      { type: 'function_call_output', call_id: 'toolu_1', output: 'FALCON' },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The notes say FALCON.' }] },
      // Unknown and interrupted calls retain everything the user saw.
      {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: '[tool view_file] {"AbsolutePath":"/w/a"}' }],
      },
      { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '[view_file result] alpha' }] },
      {
        type: 'message',
        role: 'assistant',
        content: [
          { type: 'output_text', text: '[tool mcp_bridge_Bash interrupted; result unavailable] {"command":"ls"}' },
        ],
      },
    ])
  })

  it('writes into the thread the joining session has open, before its first turn, without running one', async () => {
    const { proc, host } = setup()
    host.attach('thread-1', { onNotification() {}, onGap() {}, onExit() {} })
    const timings = { nativePrepareMs: 12 }
    expect(await codexContinuation.syncOpen!(target, conversation(), { ...context, timings })).toEqual({
      kind: 'delivered',
    })
    expect(Object.keys(timings).sort()).toEqual([
      'nativeAckMs',
      'nativeDispatchMs',
      'nativeIndexMs',
      'nativePrepareMs',
      'nativeReadMs',
      'nativeWriteMs',
    ])
    expect(timings.nativePrepareMs).toBeGreaterThanOrEqual(12)
    expect(Object.values(timings).every((ms) => Number.isInteger(ms) && ms >= 0)).toBe(true)
    expect(proc.requests('thread/inject_items')).toEqual([
      { threadId: 'thread-1', items: codexItems(conversation(), undefined, true) },
    ])
    // The session keeps it: no resume or unsubscribe of its thread, no turn.
    expect(proc.requests('thread/resume')).toEqual([])
    expect(proc.requests('thread/unsubscribe')).toEqual([])
    expect(proc.requests('turn/start')).toEqual([])
    expect(codexContinuation.sync).toBeTypeOf('function')
    expect(codexContinuation.batchUntilReply).toBe(true)
  })

  it('splits encoding from acknowledgement and accumulates each batch once', async () => {
    const { host } = setup()
    const detach = host.attach(target.nativeId, { onNotification() {}, onGap() {}, onExit() {} })
    let now = 100
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const request = host.rpc.request.bind(host.rpc)
    const rpc = vi.spyOn(host.rpc, 'request').mockImplementation(((method: string, params: unknown) => {
      if (method !== 'thread/inject_items') return request(method, params)
      now += 3
      return Promise.resolve().then(() => {
        now += 120
        return {}
      })
    }) as typeof host.rpc.request)
    try {
      const timings = {}
      for (let i = 0; i < 2; i++) await codexContinuation.syncOpen!(target, conversation(), { ...context, timings })
      expect(timings).toMatchObject({ nativeDispatchMs: 6, nativeAckMs: 240, nativeWriteMs: 246 })
      expect(timings).not.toHaveProperty('nativeRecoveryMs')
    } finally {
      rpc.mockRestore()
      clock.mockRestore()
      detach()
    }
  })

  it('writes into the app-server that holds the thread after the terminal replaced the current one', async () => {
    const procs = [setup().proc, setup().proc]
    const started = [...procs]
    const registry = new CodexHostRegistry(async () => new CodexHost(started.shift()!))
    const old = await registry.acquire('/home')
    old.attach('thread-1', { onNotification() {}, onGap() {}, onExit() {} })
    // A sign-in change in the Codex terminal: new chats get a new app-server,
    // the chat's thread stays on the old one.
    registry.replace('/home', 30_000)
    await vi.waitFor(() => expect(old.replaced).toBe(true))
    const current = await registry.acquire('/home')
    expect(current).not.toBe(old)
    holder.host = current
    expect(await codexContinuation.syncOpen!(target, conversation(), context)).toEqual({ kind: 'delivered' })
    expect(procs[0]!.requests('thread/inject_items')).toEqual([
      { threadId: 'thread-1', items: codexItems(conversation(), undefined, true) },
    ])
    expect(procs[1]!.requests('thread/inject_items')).toEqual([])
  })

  it('never writes into a thread no session holds', async () => {
    const { proc } = setup()
    expect(await codexContinuation.syncOpen!(target, conversation(), context)).toMatchObject({
      kind: 'fallback',
      reason: 'native_sync_failed',
    })
    expect(proc.requests('thread/inject_items')).toEqual([])
  })

  it('an app-server without the method fails the write', async () => {
    const { host } = setup({
      'thread/inject_items': () => {
        throw new Error('thread/inject_items not implemented')
      },
    })
    host.attach('thread-1', { onNotification() {}, onGap() {}, onExit() {} })
    await expect(codexContinuation.syncOpen!(target, conversation(), context)).rejects.toThrow('inject_items')
  })
  it.each(['sync', 'syncOpen'] as const)('declares an unavailable injection capability for %s', async (op) => {
    const { host } = setup({}, false)
    if (op === 'syncOpen') host.attach('thread-1', { onNotification() {}, onGap() {}, onExit() {} })
    expect(await codexContinuation[op]!(target, conversation(), context)).toEqual({
      kind: 'fallback',
      reason: 'no_native_sync',
    })
  })
  it('starts no thread of its own: a chat codex never ran in gets its history in the session’s own new thread', () => {
    // No seed: the joining session starts its thread as any chat does (its
    // instructions, tools, sandbox) and the conversation goes in when it opens.
    expect(codexContinuation.seed).toBeUndefined()
    expect(opensToWrite(codexContinuation)).toBe(true)
  })

  it('gives a tool result with an image as codex input images, the text beside it kept', () => {
    const items = [
      entry('a1', 'assistant', [
        { type: 'tool_use', id: 'toolu_2', name: 'mcp__user-tools__Read', input: { file_path: '/w/p.png' } },
      ]),
      entry('u1', 'user', [
        {
          type: 'tool_result',
          tool_use_id: 'toolu_2',
          content: [
            { type: 'text', text: 'the picture' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
          ] as unknown as ContentBlock[],
        },
      ]),
    ].map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
    expect(codexItems(items)[1]).toEqual({
      type: 'function_call_output',
      call_id: 'toolu_2',
      output: [
        { type: 'input_text', text: 'the picture' },
        { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
    })
  })

  it('tells an image by a remote URL as text: the app-server refuses a whole call holding one', () => {
    const remote = { type: 'image', source: { type: 'url', url: 'https://example.com/p.png' } }
    const inline = { type: 'image', source: { type: 'url', url: 'data:image/png;base64,iVBORw0KGgo=' } }
    const items = [
      entry('u0', 'user', [{ type: 'text', text: 'look' }, remote, inline] as unknown as ContentBlock[]),
      entry('a1', 'assistant', [
        { type: 'tool_use', id: 'toolu_3', name: 'mcp__user-tools__Read', input: { file_path: '/w/p.png' } },
      ]),
      entry('u1', 'user', [
        { type: 'tool_result', tool_use_id: 'toolu_3', content: [remote] as unknown as ContentBlock[] },
      ]),
    ].map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
    const out = codexItems(items)
    expect(out[0]).toEqual({
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: 'look' },
        { type: 'input_text', text: '[image: https://example.com/p.png]' },
        { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
      ],
    })
    expect(out[2]).toEqual({
      type: 'function_call_output',
      call_id: 'toolu_3',
      output: [{ type: 'input_text', text: '[image: https://example.com/p.png]' }],
    })
    expect(JSON.stringify(out)).not.toMatch(/"image_url":"https?:/)
  })

  it("counts a delivery by codex's own estimate: UTF-8 bytes / 4, an image 7373 bytes", () => {
    const { budget } = codexContinuation
    expect(budget!.tokens).toBe(100_000)
    expect(budget!.estimate('жжжж')).toBe(2) // 8 bytes
    expect(budget!.estimate([{ type: 'text', text: 'abcde' }])).toBe(2)
    expect(budget!.estimate([{ type: 'image', source: {} } as unknown as ContentBlock])).toBe(1844)
  })

  it('gives every block of one log entry its own key, the same on every delivery', () => {
    const items = [
      entry('a1', 'assistant', [
        { type: 'tool_use', id: 'g:1', name: 'view_file', input: {} },
        { type: 'tool_use', id: 'g:2', name: 'list_dir', input: {} },
      ]),
      entry('u1', 'user', [
        { type: 'tool_result', tool_use_id: 'g:1', content: 'one' },
        { type: 'tool_result', tool_use_id: 'g:2', content: 'two' },
      ]),
    ].map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
    const keys = portableTurns(items, 'codex').map((t) => t.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(portableTurns(items, 'codex').map((t) => t.key)).toEqual(keys)
  })

  it('the items it writes do not come back as thread items: raw response items are not projected', () => {
    // Codex reports injected items only as raw response items (app-server
    // thread_lifecycle.rs), sent only to clients that asked for raw events.
    const item = { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'x' }] }
    expect(
      new CodexEventNormalizer().normalize('rawResponseItem/completed', { threadId: 't', turnId: 'u', item }),
    ).toEqual([])
  })
})

it('background delivery resumes and releases an idle thread without a model turn', async () => {
  const { host, proc } = setup()
  expect(await codexContinuation.sync!(target, conversation(), context)).toEqual({ kind: 'delivered' })
  expect(proc.requests('thread/resume')).toHaveLength(1)
  expect(proc.requests('thread/inject_items')).toHaveLength(1)
  expect(proc.requests('thread/unsubscribe')).toEqual([{ threadId: target.nativeId }])
  expect(proc.requests('turn/start')).toHaveLength(0)
  expect(host.owner(target.nativeId)).toBeFalsy()
})

it('background resume supplies a valid transport even for disabled MCP servers', async () => {
  const { proc } = setup({
    'thread/resume': (p) => {
      // The real 0.170.0 CLI rejects this before inject_items: disabled
      // servers still deserialize an McpServerTransportConfig.
      for (const server of Object.values(p.config.mcp_servers) as Record<string, unknown>[]) {
        if (typeof server.url !== 'string' && typeof server.command !== 'string')
          throw new Error('failed to load configuration: invalid transport in mcp_servers.bridge')
        expect(server.enabled).toBe(false)
        expect(server.required).toBe(false)
        expect(server.http_headers).toBeUndefined()
      }
      return { thread: { id: p.threadId, path: null } }
    },
  })
  expect(await codexContinuation.sync!(target, conversation(), context)).toEqual({ kind: 'delivered' })
  expect(proc.requests('thread/inject_items')).toHaveLength(1)
  expect(proc.requests('turn/start')).toHaveLength(0)
})

it.each(['absent', 'empty', 'partial'].flatMap((initial) => ['open', 'background'].map((mode) => ({ initial, mode }))))(
  'uses durable receipts with an initially $initial rollout in $mode delivery after a failed response',
  async ({ initial, mode }) => {
    const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-receipts-'))
    const rollout = path.join(dir, 'rollout.jsonl')
    if (initial !== 'absent') {
      const accepted = initial === 'partial' ? codexItems(conversation(), undefined, true).slice(0, 2) : []
      fs.writeFileSync(
        rollout,
        accepted.map((payload) => JSON.stringify({ type: 'response_item', payload }) + '\n').join(''),
      )
    }
    let fail = true
    const { proc, host } = setup({
      'thread/read': () => ({ thread: { path: rollout } }),
      'thread/inject_items': (p) => {
        fs.appendFileSync(
          rollout,
          p.items.map((payload: unknown) => JSON.stringify({ type: 'response_item', payload })).join('\n') + '\n',
        )
        if (fail) {
          fail = false
          throw new Error('response lost after native flush')
        }
        return {}
      },
    })
    const detach =
      mode === 'open' ? host.attach(target.nativeId, { onNotification() {}, onGap() {}, onExit() {} }) : () => {}
    const sync = mode === 'open' ? codexContinuation.syncOpen! : codexContinuation.sync!
    try {
      await expect(sync(target, conversation(), context)).rejects.toThrow('response lost')
      expect(await sync(target, conversation(), context)).toEqual({ kind: 'delivered' })
      expect(proc.requests('thread/inject_items')).toHaveLength(1)
      const rows = fs
        .readFileSync(rollout, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line).payload.id)
      expect(new Set(rows).size).toBe(rows.length)
      expect(rows).toEqual(codexItems(conversation(), undefined, true).map((item) => item.id))
    } finally {
      detach()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
)

it.each(['EACCES', 'EIO'])('does not inject without readable receipts on %s', async (code) => {
  const { proc, host } = setup({ 'thread/read': () => ({ thread: { path: '/unreadable-rollout.jsonl' } }) })
  const detach = host.attach(target.nativeId, { onNotification() {}, onGap() {}, onExit() {} })
  const read = vi
    .spyOn(fsp, 'open')
    .mockRejectedValueOnce(Object.assign(new Error('cannot read durable receipts'), { code }))
  try {
    await expect(codexContinuation.syncOpen!(target, conversation(), context)).rejects.toMatchObject({ code })
    expect(proc.requests('thread/inject_items')).toHaveLength(0)
  } finally {
    read.mockRestore()
    detach()
  }
})

it('confirms delivery without duplicating when thread/inject_items times out after 30s following rollout flush', async () => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'codex-timeout-'))
  const rollout = path.join(dir, 'rollout.jsonl')
  let advertisedPath: string | null = null
  const { proc, host } = setup({
    'thread/read': () => ({ thread: { path: advertisedPath } }),
  })
  const origRequest = host.rpc.request.bind(host.rpc)
  let injectCalls = 0
  const spy = vi.spyOn(host.rpc, 'request').mockImplementation(((method: string, params: any, opts?: any) => {
    if (method === 'thread/inject_items') {
      injectCalls++
      advertisedPath = rollout
      fs.appendFileSync(
        rollout,
        params.items.map((payload: unknown) => JSON.stringify({ type: 'response_item', payload })).join('\n') + '\n',
      )
      return Promise.reject(new JsonRpcTimeoutError('thread/inject_items', 30_000))
    }
    return origRequest(method, params, opts)
  }) as typeof host.rpc.request)
  const detach = host.attach(target.nativeId, { onNotification() {}, onGap() {}, onExit() {} })
  try {
    const timings = {}
    expect(await codexContinuation.syncOpen!(target, conversation(), { ...context, timings })).toEqual({
      kind: 'delivered',
    })
    expect(timings).toHaveProperty('nativeRecoveryMs')
    expect(injectCalls).toBe(1)
    // A subsequent retry also sees every durable receipt and injects nothing.
    expect(await codexContinuation.syncOpen!(target, conversation(), context)).toEqual({ kind: 'delivered' })
    expect(injectCalls).toBe(1)
    expect(proc.requests('thread/inject_items')).toHaveLength(0)
  } finally {
    spy.mockRestore()
    detach()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
