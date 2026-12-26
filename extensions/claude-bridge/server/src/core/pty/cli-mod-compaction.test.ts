// Live on 6.3.274: a compaction that kept the chat's system prompt streamed its
// summary into the chat as an answer. The CLI's module names the compaction
// before the summary is requested.
import { expect, it } from 'vitest'
import { fixture } from './cli-mod-module.test-support'

it('knows a compaction before the CLI goes on to request its summary', async () => {
  const f = await fixture()
  await f.turn('t1')
  await f.tick()
  let atRequest = false
  await f.run('classic.PreCompact', { trigger: 'auto' }, () => {
    atRequest = f.transport.compaction.covers(undefined)
  })
  expect(atRequest).toBe(true)
  await f.run('classic.PostCompact', {})
  expect(f.transport.compaction.covers(undefined)).toBe(false)
})

it('keeps the compaction of a subagent apart from the main agent', async () => {
  const f = await fixture()
  await f.run('classic.PreCompact', { trigger: 'auto', agent_id: 'child' })
  expect(f.transport.compaction.covers('child')).toBe(true)
  expect(f.transport.compaction.covers(undefined)).toBe(false)
})

it.each([
  [
    'a /compact that failed',
    async (f: Awaited<ReturnType<typeof fixture>>) => {
      await f.run('command.run', {}, () => f.run('classic.PreCompact', { trigger: 'manual' }))
    },
  ],
  [
    'the end of the turn',
    async (f: Awaited<ReturnType<typeof fixture>>) => {
      await f.turn('t1')
      await f.tick()
      await f.run('classic.PreCompact', { trigger: 'auto' })
      await f.run('turn.complete', { turnId: 't1' })
      await f.tick()
    },
  ],
])('%s closes it', async (_name, act) => {
  const f = await fixture()
  await act(f)
  expect(f.transport.compaction.covers(undefined)).toBe(false)
})
