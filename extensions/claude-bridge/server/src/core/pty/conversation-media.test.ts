import { expect, it, vi } from 'vitest'
import type { EngineDriver } from './engine-driver'
import type { PtySession } from './types'
import { withWorkspaceAttachments } from './conversation-media'
import { sendMcpCall } from './session-mcp-call'

vi.mock('./session-mcp-call', () => ({ sendMcpCall: vi.fn() }))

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
