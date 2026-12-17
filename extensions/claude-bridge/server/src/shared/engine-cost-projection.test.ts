import { expect, it } from 'vitest'
import { EngineCostProjection } from '@kamin/bridge-contracts/engine-cost-projection'

const usage = (uuid: string) => ({
  uuid,
  type: 'system',
  subtype: 'api_usage',
  engine: 'test-engine',
  usage: { input_tokens: 10 },
})
const cost = (uuid: string, costUsd: number) => ({
  uuid,
  type: 'system',
  subtype: 'engine_cost',
  engine: 'test-engine',
  costMode: 'cumulative',
  costUsd,
})

it('keeps pending usage through zero and lower cumulative observations', () => {
  const p = new EngineCostProjection()
  p.accept(usage('one'))
  p.accept(cost('first', 0.1))
  p.accept(usage('two'))
  p.accept(cost('zero', 0))
  const report = p.accept(cost('later', 0.14))!
  expect(report.usd).toBeCloseTo(0.04)
  expect(JSON.stringify(report)).toContain('two')
})

it('checkpoints constant state per conversation and processes a late report without a usage array', () => {
  const p = new EngineCostProjection()
  for (let n = 0; n < 10_000; n++) p.accept(usage(`u${n}`))
  expect(JSON.stringify(p.state).length).toBeLessThan(512)
  expect(JSON.stringify(p.accept(cost('late', 1))).length).toBeLessThan(512)
})
