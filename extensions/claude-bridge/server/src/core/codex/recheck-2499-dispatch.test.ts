import { expect, it } from 'vitest'
import { TurnSender } from './turn-sender'
import { TurnSettings } from './turn-settings'
import { CodexTranscriptProjector } from './transcript'
const base = { threadId: 't', at: 1 }
const tokens = {
  inputTokens: 1,
  cachedInputTokens: 0,
  cacheWriteInputTokens: 0,
  outputTokens: 1,
  reasoningOutputTokens: 0,
  totalTokens: 2,
}
const answer = (p: CodexTranscriptProjector, turnId: string) =>
  p.project({ ...base, turnId, kind: 'message.assistant', text: 'ok', id: 'r' })[0]!.message?.model
const usage = (p: CodexTranscriptProjector, turnId: string) =>
  p.project({ ...base, turnId, kind: 'usage', last: tokens, total: tokens, contextWindow: 100 })[0]!.model
it.each([true, false, 'native-first'])('switch before first event = %s', async (early) => {
  const settings = new TurnSettings({} as never),
    p = new CodexTranscriptProjector()
  const pick = (s: string) => {
    settings.pickModel(s)
    p.setModel(s)
  }
  const rpc = Promise.withResolvers<{ turn: { id: string } }>()
  let sent: string | undefined
  const host = {
    rpc: {
      request: (_: string, params: { model?: string }) => {
        sent = params.model
        return rpc.promise
      },
    },
  }
  const sender = new TurnSender(
    host as never,
    { id: null, accepted: () => {} } as never,
    settings,
    { emit: (e: Parameters<typeof p.project>[0]) => p.project(e) } as never,
    () => 't',
  )
  pick('one')
  const pending = sender.deliver([{ type: 'text', text: 'go', text_elements: [] }])
  expect(sent).toBe('one')
  if (early) pick('two')
  if (early === 'native-first') {
    p.project(sender.annotate({ ...base, turnId: 'a', kind: 'turn.started' }))
    expect(usage(p, 'a')).toBe(sent)
  }
  rpc.resolve({ turn: { id: 'a' } })
  await pending
  p.project({ ...base, turnId: 'a', kind: 'turn.started' })
  if (!early) pick('two')
  expect(settings.forTurn().params.model).toBe('two')
  expect([answer(p, 'a'), usage(p, 'a')]).toEqual([sent, sent])
})
it('late usage after 256 further turns retains a reroute', () => {
  const p = new CodexTranscriptProjector()
  p.setModel('one')
  p.project({ ...base, kind: 'model.rerouted', turnId: 'first', from: 'one', to: 'fallback', reason: 'busy' })
  for (let i = 0; i < 256; i++) p.project({ ...base, kind: 'turn.started', turnId: String(i) })
  expect(usage(p, 'first')).toBe('fallback')
})
it('does not relabel an evicted turn or overwrite a reroute on late acceptance', () => {
  const p = new CodexTranscriptProjector()
  p.setModel('one')
  p.project({ ...base, kind: 'turn.started', turnId: 'old' })
  p.project({ ...base, kind: 'model.rerouted', turnId: 'new', from: 'one', to: 'fallback', reason: 'busy' })
  p.project({ ...base, kind: 'turn.requestAccepted', turnId: 'new', requestedModel: 'one', requestedEffort: null })
  expect(usage(p, 'new')).toBe('fallback')
  p.setModel('two')
  for (let i = 0; i < 256; i++) p.project({ ...base, kind: 'turn.started', turnId: String(i) })
  expect(usage(p, 'old')).toBeUndefined()
  expect(answer(p, 'old')).toBeUndefined()
})
