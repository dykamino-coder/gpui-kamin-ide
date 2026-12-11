import { afterEach, expect, it, vi } from 'vitest'
import type { EngineDriver } from './engine-driver'
import type { PtySession } from '../types/pty'
import {
  preparationWorkspaceAttachments,
  settlePreparationAttachment,
  withWorkspaceAttachments,
} from './conversation-media'
import { sendMcpCall } from './session-mcp-call'
import { sendToClient } from './session-io'
import type { WebSocket } from 'ws'

vi.mock('./session-mcp-call', () => ({ sendMcpCall: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn(() => true) }))
afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

it.each(['seed', 'sync', 'syncOpen'] as const)(
  'cold Resume supplies workspace Read to %s for every driver',
  async (operation) => {
    for (const id of ['claude', 'codex', 'antigravity'] as const) {
      const ws = {} as WebSocket
      const native = vi.fn(async (_target, _items, context) => {
        const image = context.readAttachment('/workspace/original.png')
        const request = vi.mocked(sendToClient).mock.calls.at(-1)![1] as { requestId: string }
        expect(
          settlePreparationAttachment({} as WebSocket, {
            type: 'mcp:response',
            requestId: request.requestId,
            result: {},
          }),
        ).toBe(false)
        const result = { content: [{ type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' }] }
        expect(settlePreparationAttachment(ws, { type: 'mcp:response', requestId: request.requestId, result })).toBe(
          true,
        )
        expect(await image).toEqual({ type: 'base64', media_type: 'image/png', data: 'cGl4ZWxz' })
        expect(settlePreparationAttachment(ws, { type: 'mcp:response', requestId: request.requestId, result })).toBe(
          true,
        )
        return { kind: 'delivered' }
      })
      const driver = withWorkspaceAttachments(
        { id, continuation: { [operation]: native } } as unknown as EngineDriver,
        preparationWorkspaceAttachments(ws),
      )
      await driver.continuation![operation]!(
        { engine: id, nativeId: 'target', settingsDir: '/native', model: null },
        [],
        { log: '/log', conversationId: 'chat' },
      )
      expect(native).toHaveBeenCalledOnce()
    }
  },
)

it('cold Resume Read has a single bounded denied or timeout outcome', async () => {
  vi.useFakeTimers()
  const ws = {} as WebSocket
  const read = preparationWorkspaceAttachments(ws)
  const denied = read('/missing.png')
  const rejection = expect(denied).rejects.toThrow('permission denied')
  const request = vi.mocked(sendToClient).mock.calls.at(-1)![1] as { requestId: string }
  expect(
    settlePreparationAttachment(ws, { type: 'mcp:denied', requestId: request.requestId, reason: 'permission denied' }),
  ).toBe(true)
  await rejection
  const timeout = expect(read('/late.png')).rejects.toThrow('timed out')
  await vi.advanceTimersByTimeAsync(30_000)
  await timeout
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['seed', 'sync', 'syncOpen'] as const)(
  'reads original workspace pixels through %s, for every target',
  async (operation) => {
    for (const id of ['claude', 'codex', 'antigravity'] as const) {
      vi.mocked(sendMcpCall).mockResolvedValue({
        content: [{ type: 'image', mimeType: 'image/png', data: 'cGl4ZWxz' }],
      })
      const native = vi.fn(async (_target, _items, context) => {
        expect(await context.readAttachment('/workspace/.bridge-uploads/17/pasted-image.png')).toEqual({
          type: 'base64',
          media_type: 'image/png',
          data: 'cGl4ZWxz',
        })
        return { kind: 'delivered' }
      })
      const session = { id: 'source', ws: {} } as PtySession
      const driver = withWorkspaceAttachments(
        { id, continuation: { [operation]: native } } as unknown as EngineDriver,
        session,
      )
      await driver.continuation![operation]!(
        { engine: id, nativeId: 'target', settingsDir: '/native', model: null },
        [],
        { log: '/log', conversationId: 'chat' },
      )
      expect(sendMcpCall).toHaveBeenLastCalledWith(
        session,
        'Read',
        { file_path: '/workspace/.bridge-uploads/17/pasted-image.png' },
        expect.any(AbortSignal),
      )
    }
  },
)
