import { expect, it } from 'vitest'
import { RULE_MARK, RuleMarks } from './rule-marks'

it('finds every rule in a body, wherever its chunks are cut', () => {
  const body = Buffer.from(
    JSON.stringify({
      text: `я ${RULE_MARK}0123456789ab] (user, a.md)\n\nx\n\n${RULE_MARK}ba9876543210] (project, b.md)`,
    }),
  )
  for (let cut = 0; cut <= body.length; cut++) {
    const marks = new RuleMarks()
    marks.push(body.subarray(0, cut))
    marks.push(body.subarray(cut))
    expect([...marks.ids]).toEqual(['0123456789ab', 'ba9876543210'])
  }
})
