import { expect, it } from 'vitest'
import { claudeNativeCapacity, listClaudeModels } from './claude-models'
import { nativePortionLimit, observeNativeWindow } from '../engine/native-capacity'
import { prepareDelivery } from '../conversation/prepare-delivery'
import { claudeContinuation } from './claude-journal'

it('bounds a fresh Claude target before its first runtime window observation', async () => {
  for (const model of await listClaudeModels()) {
    expect(model.capacity?.source).toBe('catalog')
    const limit = nativePortionLimit(model.capacity!)!
    expect(limit).toBeGreaterThan(0)
    const delivery = prepareDelivery(
      null,
      [
        {
          offset: 0,
          end: 100,
          entry: { type: 'user', uuid: 'old', message: { role: 'user', content: 'x'.repeat(7_400_000) } },
        },
        {
          offset: 100,
          end: 200,
          entry: { type: 'user', uuid: 'tail', message: { role: 'user', content: 'latest question' } },
        },
      ],
      { engine: 'codex', target: 'claude', model: model.model, conversationId: 'b7' },
      { ...claudeContinuation.budget!, capacity: limit },
    )
    expect(delivery.earlier).toContain('project_session_read')
    expect(delivery.items.map((item) => item.entry.uuid)).toEqual(['tail'])
  }
})

it('uses the exact runtime model window and leaves unknown model capacity unknown', () => {
  observeNativeWindow('claude', 'private-model', 123_456)
  expect(claudeNativeCapacity('private-model').windowTokens).toBe(123_456)
  expect(claudeNativeCapacity('another-private-model').windowTokens).toBeNull()
  expect(claudeNativeCapacity(null).source).toBe('catalog')
})
