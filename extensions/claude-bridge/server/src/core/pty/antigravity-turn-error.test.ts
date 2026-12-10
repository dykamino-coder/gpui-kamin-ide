import { expect, it } from 'vitest'
import { antigravityTurnError } from './antigravity-turn-error'

// The text agy gave on 10.12 for a Gemini turn on an exhausted quota.
const QUOTA = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 58h29m20s.'
const RAW = `generating and executing: transport error (ResourceExhausted, HTTP 429): ${QUOTA}: RESOURCE_EXHAUSTED (code 429): ${QUOTA}`

it('says the quota sentence once', () => {
  const text = antigravityTurnError(RAW)
  expect(text).toBe(`generating and executing: transport error (ResourceExhausted, HTTP 429): ${QUOTA}`)
  expect(text.split('Individual quota reached').length - 1).toBe(1)
})

it('keeps an appended status that adds something, and any other error as it is', () => {
  const different =
    'generating and executing: transport error (Unavailable, HTTP 503): backend busy: UNAVAILABLE (code 503): try again later'
  expect(antigravityTurnError(different)).toBe(different)
  expect(antigravityTurnError('Antigravity turn failed')).toBe('Antigravity turn failed')
})
