// The ChatGPT model selector through the codex driver: a list read that fails
// after one succeeded keeps the names the server last read (model-names.ts),
// as every other engine does, instead of sending an empty list.
import { afterEach, expect, it, vi } from 'vitest'
import type { WebSocket as WS } from 'ws'

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const runtime = vi.hoisted(() => ({
  availability: vi.fn(async () => ({ available: true, version: null, reason: null, observedAt: '' })),
  models: { list: vi.fn() },
  account: { status: async () => ({ loggedIn: true }) },
}))
vi.mock('./session-io', () => ({ sendToClient: (_ws: unknown, msg: Record<string, unknown>) => sent.push(msg) }))
vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => runtime }))

import { resetEngineModelsForTests } from '../engine/model-names'
import type { EngineModel } from './engine-driver'
import { handleAgentWsMessage } from './session-ws-agent'

const gpt: EngineModel = {
  id: 'gpt-6.2-sol',
  model: 'gpt-6.2-sol',
  displayName: 'GPT-6.2-Sol',
  description: '',
  isDefault: true,
  defaultReasoningEffort: null,
  reasoningEfforts: [],
}

afterEach(() => {
  resetEngineModelsForTests()
  sent.length = 0
  runtime.models.list.mockReset()
})

it('keeps the last ChatGPT list when a later read fails, and says why', async () => {
  const ws = {} as WS
  runtime.models.list.mockResolvedValueOnce([gpt])
  await handleAgentWsMessage(ws, { type: 'engine:models', engine: 'codex' }, 'token')
  runtime.models.list.mockRejectedValueOnce(new Error('model/list timed out after 30000ms'))
  await handleAgentWsMessage(ws, { type: 'engine:models', engine: 'codex' }, 'token')
  expect(sent.map((m) => [m.type, (m.models as EngineModel[]).map((e) => e.model), typeof m.error])).toEqual([
    ['engine:models', ['gpt-6.2-sol'], 'undefined'],
    ['engine:models', ['gpt-6.2-sol'], 'string'],
  ])
})
