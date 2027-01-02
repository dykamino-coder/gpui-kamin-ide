import { expect, it } from 'vitest'
import { LARGE, LOW_PANEL, ORB_STEP_MS, ORB_STEPS, orbPictures, SMALL } from './orb'
import fixture from './orb.fixture.json'

// The program checks its own against the same file (`ui/orb/net.rs`).
it('draws the ball that the program draws', () => {
  expect([LOW_PANEL, ORB_STEP_MS, ORB_STEPS]).toEqual([fixture.low, fixture.step, fixture.steps])
  for (const { ball, side, at, covered } of fixture.pictures) {
    const drawn = orbPictures(ball === 'large' ? LARGE : SMALL, side)(at)
    const kept = Buffer.from(covered, 'base64')
    expect(drawn.length).toBe(kept.length)
    expect(Math.max(...drawn.map((value, i) => Math.abs(value - kept[i]!)))).toBeLessThanOrEqual(1)
  }
})