import { describe, expect, it } from 'vitest'
import { KNOWN_ENGINES, type CodexModelInfo } from '../../shared/types'
import {
  FALLBACK_MODELS,
  entryOf,
  modelOptions,
  modelsOf,
  pickedModel,
  planModelSelection,
  selectedOption,
} from './model-options'

const [first, second, third] = KNOWN_ENGINES
const entry = (id: string, model: string, extra: Partial<CodexModelInfo> = {}): CodexModelInfo =>
  ({ id, model, displayName: id, description: '', isDefault: false, defaultReasoningEffort: null, reasoningEfforts: [], ...extra })

describe('model picker choices', () => {
  it('stands in for the legacy engine with current versions only, Opus 5.5 the default', () => {
    expect(modelsOf(first!.id, undefined).map(m => m.model)).toEqual([
      'claude-opus-5-5',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'claude-fable-5-2',
    ])
    expect(FALLBACK_MODELS.find(m => m.isDefault)?.model).toBe('claude-opus-5-5')
    // Another engine without its list has none until the server sends it.
    expect(modelsOf(second!.id, undefined)).toEqual([])
  })

  it('keeps a session already running on a model its engine does not list', () => {
    // Убранный из списка выбор не стирает модель идущей сессии: она
    // показывается как есть и молча не подменяется.
    for (const id of ['claude-opus-5', 'claude-fable-5-1', 'haiku']) {
      expect(selectedOption(id, FALLBACK_MODELS, first!)).toMatchObject({ value: id, name: id })
    }
    expect(selectedOption(undefined, [], second!).name).toBe(second!.name)
  })
})

describe('an engine list in the picker', () => {
  const models = [
    entry('gpt-5.5', 'gpt-5.5', { displayName: 'GPT-5.5', description: 'Frontier', isDefault: true }),
    entry('gpt-5.4-mini', 'gpt-5.4-mini', { displayName: '' }),
    entry('broken', '', { displayName: 'broken' }),
  ]

  it('lists the models by display name and skips empty ids, with the engine icon', () => {
    expect(modelOptions(models, second!).map(o => [o.value, o.name, o.icon])).toEqual([
      ['gpt-5.5', 'GPT-5.5', second!.icon],
      ['gpt-5.4-mini', 'gpt-5.4-mini', second!.icon],
    ])
  })

  it('changes the model inside the same agent and continues the chat across agents', () => {
    expect(planModelSelection(first!.id, 'claude-sonnet-5-5', first!.id)).toEqual({ kind: 'change', model: 'claude-sonnet-5-5' })
    expect(planModelSelection(first!.id, 'gpt-5.5', second!.id)).toEqual({ kind: 'switch', engine: second!.id, model: 'gpt-5.5' })
    // A model id one engine shares with another goes where its group belongs.
    expect(planModelSelection(first!.id, 'claude-opus-5-5-high', third!.id))
      .toEqual({ kind: 'switch', engine: third!.id, model: 'claude-opus-5-5-high' })
  })

  it('without a tab remembers a pick of the legacy engine and opens a chat on another', () => {
    expect(planModelSelection(null, 'claude-haiku-5-5', first!.id)).toEqual({ kind: 'remember', model: 'claude-haiku-5-5' })
    expect(planModelSelection(null, 'gpt-5.5', second!.id)).toEqual({ kind: 'new-chat', engine: second!.id, model: 'gpt-5.5' })
  })
})

describe('model families with level variants', () => {
  const neon = entry('gemini-4-neon', 'gemini-4-neon-high', {
    reasoningEfforts: ['low', 'high'], efforts: { low: 'gemini-4-neon-low', high: 'gemini-4-neon-high' },
  })
  const carbon = entry('gemini-4-carbon', 'gemini-4-carbon-medium', {
    reasoningEfforts: ['low', 'medium', 'xhigh'],
    efforts: { low: 'gemini-4-carbon-low', medium: 'gemini-4-carbon-medium', xhigh: 'gemini-4-carbon-xhigh' },
  })
  const plain = entry('orchestrator-neon', 'orchestrator-neon', { efforts: {} })
  const models = [neon, carbon, plain]

  it('finds the family of any variant the server names, and only those', () => {
    expect(entryOf('gemini-4-neon-low', models)).toBe(neon)
    expect(entryOf('gemini-4-neon-high', models)).toBe(neon)
    expect(entryOf('orchestrator-neon', models)).toBe(plain)
    expect(entryOf('gemini-4-neon-xhigh', models)).toBeUndefined()
  })

  it('shows the family of the running variant, or the id as it is', () => {
    expect(selectedOption('gemini-4-neon-low', models, third!)).toMatchObject({ value: 'gemini-4-neon-high', name: 'gemini-4-neon' })
    expect(selectedOption('unknown-x', models, third!)).toMatchObject({ value: 'unknown-x', name: 'unknown-x' })
  })

  it('keeps the chat level when the new family has it, else takes the family default', () => {
    expect(pickedModel(carbon, 'xhigh')).toBe('gemini-4-carbon-xhigh')
    expect(pickedModel(carbon, 'high')).toBe('gemini-4-carbon-medium')
    expect(pickedModel(neon, 'low')).toBe('gemini-4-neon-low')
    expect(pickedModel(plain, 'high')).toBe('orchestrator-neon')
    expect(pickedModel(neon, null)).toBe('gemini-4-neon-high')
  })
})
