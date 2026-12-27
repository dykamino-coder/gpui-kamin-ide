import { expect, it } from 'vitest'
import { CodexTranscriptProjector } from './transcript'

it('uses the responding model across settings changes, delayed usage and reroutes', () => {
  const p = new CodexTranscriptProjector()
  const base = { threadId: 't', at: 1 }
  const tokens = {
    inputTokens: 10,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 2,
    reasoningOutputTokens: 0,
    totalTokens: 12,
  }
  const answer = (turnId: string) =>
    p.project({ ...base, kind: 'message.assistant', id: turnId, turnId, text: 'ok' })[0]?.message
  p.setModel('first')
  p.project({ ...base, kind: 'turn.started', turnId: 'u' })
  p.setModel('next')
  expect.soft(answer('u')).toMatchObject({ model: 'first' })
  p.project({ ...base, kind: 'turn.started', turnId: 'v' })
  const [usage] = p.project({ ...base, kind: 'usage', turnId: 'u', last: tokens, total: tokens, contextWindow: 1000 })
  expect.soft(usage).toMatchObject({ model: 'first' })
  p.project({ ...base, kind: 'model.rerouted', turnId: 'u', from: 'first', to: 'overflow', reason: 'capacity' })
  expect.soft(answer('v')).toMatchObject({ model: 'next' })
  expect.soft(answer('u')).toMatchObject({ model: 'overflow' })
})
