// A model's name is its engine's catalog name, for the switch dividers the
// journal records and for the selector list a client receives. Lists are
// recorded shapes: the stand's codex catalog (slug → display_name) and agy's
// `agy models` lines as its console names them.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WebSocket as WS } from 'ws'

const sent = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const driver = vi.hoisted(() => ({ listModels: vi.fn() }))
vi.mock('../pty/session-io', () => ({ sendToClient: (_ws: unknown, msg: Record<string, unknown>) => sent.push(msg) }))
vi.mock('../pty/engine-drivers', () => ({ engineDriver: () => driver }))

import { engineLabel } from '../conversation/engine-label'
import { buildSwitchEntry } from '../conversation/switch-record'
import { agyModelEntries } from '../pty/antigravity-models'
import { parseAgyModels } from '../pty/antigravity-catalog'
import { handleAgentWsMessage } from '../pty/session-ws-agent'
import type { EngineModel } from '../pty/engine-driver'
import { engineModelName, rememberEngineModels, resetEngineModelsForTests } from './model-names'

const agyModels = agyModelEntries(
  parseAgyModels(
    [
      'Fetching models...',
      'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
      'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
      'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    ].join('\n'),
  ),
  undefined,
)
const codex = (model: string, displayName: string): EngineModel => ({
  id: model,
  model,
  displayName,
  description: '',
  isDefault: false,
  defaultReasoningEffort: null,
  reasoningEfforts: [],
})
const codexModels = [codex('gpt-6.2-sol', 'GPT-6.2-Sol'), codex('gpt-6-luna', 'GPT-6-Luna')]

afterEach(() => {
  resetEngineModelsForTests()
  sent.length = 0
  driver.listModels.mockReset()
})

describe("a model's name is its engine's", () => {
  it('names switch dividers from the catalogs, a variant by its family', () => {
    rememberEngineModels('antigravity', agyModels)
    rememberEngineModels('codex', codexModels)
    expect(engineLabel('antigravity', 'gemini-4-hydrogen-medium')).toBe('Gemini 4 Hydrogen')
    expect(engineLabel('codex', 'gpt-6.2-sol')).toBe('GPT-6.2-Sol')
    expect(engineLabel('claude', 'claude-haiku-5-5')).toBe('Haiku 5.5')
    const marker = buildSwitchEntry({
      to: {
        engine: 'antigravity',
        model: 'gemini-4-hydrogen-medium',
        label: engineLabel('antigravity', 'gemini-4-hydrogen-medium'),
      },
      sessionId: 's',
    })
    expect(marker.content).toBe('→ Gemini 4 Hydrogen')
    // The record keeps the id: only the words shown are the engine's name.
    expect(marker.model).toBe('gemini-4-hydrogen-medium')
  })

  it('uses the id only for a model no list names, and the engine without a model', () => {
    expect(engineLabel('codex', 'gpt-6.2-sol')).toBe('GPT-6.2-Sol')
    expect(engineLabel('codex', 'gpt-6.3-astra')).toBe('GPT-6.3-Astra')
    expect(engineLabel('codex', 'gpt-9-unlisted')).toBe('gpt-9-unlisted')
    expect(engineLabel('codex', null)).toBe('ChatGPT')
    rememberEngineModels('codex', codexModels)
    expect(engineModelName('codex', 'gpt-9-unlisted')).toBeNull()
  })

  it('keeps the names through a list read that fails, for the client too', async () => {
    const ws = {} as WS
    driver.listModels.mockResolvedValueOnce(agyModels)
    await handleAgentWsMessage(ws, { type: 'engine:models', engine: 'antigravity' }, 'token')
    driver.listModels.mockRejectedValueOnce(new Error('Antigravity model list is unavailable'))
    await handleAgentWsMessage(ws, { type: 'engine:models', engine: 'antigravity' }, 'token')
    expect(sent.map((m) => [m.type, (m.models as EngineModel[]).length, m.error ?? null])).toEqual([
      ['engine:models', 1, null],
      ['engine:models', 1, 'Antigravity model list is unavailable'],
    ])
    rememberEngineModels('antigravity', [])
    expect(engineModelName('antigravity', 'gemini-4-hydrogen-high')).toBe('Gemini 4 Hydrogen')
  })
})
