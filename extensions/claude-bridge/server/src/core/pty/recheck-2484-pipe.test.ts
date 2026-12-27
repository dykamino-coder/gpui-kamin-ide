import { expect, it, vi } from 'vitest'
import { nameFileCaller } from './file-caller'
import { sendMcpCall, handleMcpResponse } from './session-mcp-call'

const file = 'local/SKILL.md'
type Frame = { input: { file_path: string }; authorizeComponent?: boolean }
const frames: Frame[] = []
vi.mock('./user-components', () => ({
  COMPONENT_URI: 'bridge-component://',
  readComponent: () => ({ source: file, content: [{ type: 'text', text: 'published v1' }] }),
}))
vi.mock('./session-io', () => ({
  WS_SEND_MAX_BUFFER: 16 * 1024 * 1024,
  sendToClient: (_: unknown, msg: Frame) => {
    frames.push(msg)
    return true
  },
}))
vi.mock('./claude-plan-file', () => ({ planFileCall: () => undefined }))
vi.mock('./attachment-read', () => ({ readServerAttachment: () => undefined }))
vi.mock('../hooks/call-offer', () => ({ hookOffer: () => ({}) }))
vi.mock('../hooks/task-completed', () => ({}))
vi.mock('./commands-change', () => ({ commandsChanged: () => {} }))
vi.mock('./client-elicitation', () => ({}))
vi.mock('../logging', () => ({ debugLog: () => {} }))
vi.mock('./mcp-call-timeout', () => ({ mcpCallTimeoutMs: () => null }))
const session = {
  id: 's',
  engine: 'codex',
  cliConversationId: 'main',
  mcpCallCount: 0,
  ws: { readyState: 1 },
} as unknown as Parameters<typeof nameFileCaller>[0]
it('marks the live source as an access probe before delivering the published copy', async () => {
  const input = { file_path: 'bridge-component://id/SKILL.md' }
  nameFileCaller(session, input, 'one')
  const answer = sendMcpCall(session, 'Read', input, undefined, 'r')
  const msg = frames[0]!
  expect(msg.input.file_path).toBe(file)
  expect(msg.authorizeComponent).toBe(true)
  handleMcpResponse('r', { content: [{ type: 'text', text: 'new local v2' }] })
  expect(await answer).toMatchObject({ content: [{ text: 'published v1' }] })
})
