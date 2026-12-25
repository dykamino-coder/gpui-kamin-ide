import { describe, expect, it } from 'vitest'
import { execFileSync } from 'child_process'

import { isEffortLevel, isSafeModelId, PRE_MODEL_SWITCH_ALLOW_OUTPUT, preModelSwitchAllowMatcher } from './live-switch'

describe('live switch commands', () => {
  it('accepts only the CLI effort levels', () => {
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) expect(isEffortLevel(level)).toBe(true)
    for (const bad of ['', 'auto', 'HIGH', 'high\r/exit', undefined, 3]) expect(isEffortLevel(bad)).toBe(false)
  })

  it('rejects model ids that could submit a second prompt line', () => {
    for (const ok of ['claude-sonnet-4-6', 'opus[1m]', 'us.anthropic.claude-opus-4-8-v1:0', 'gw/model@2'])
      expect(isSafeModelId(ok)).toBe(true)
    for (const bad of ['', 'a b', 'x\r/exit', 'x\n', '-flag', 'm'.repeat(200)]) expect(isSafeModelId(bad)).toBe(false)
  })

  it('PreModelSwitch hook prints an allow decision and drains stdin', () => {
    expect(JSON.parse(PRE_MODEL_SWITCH_ALLOW_OUTPUT)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreModelSwitch',
        permissionDecision: 'allow',
        permissionDecisionReason: 'Model switch requested from the Bridge chat',
      },
    })
    const hook = preModelSwitchAllowMatcher().hooks[0]!
    expect(hook.type).toBe('command')
    if (process.platform === 'win32') return // the CLI runs it with sh inside the Linux container
    const out = execFileSync('sh', ['-c', hook.command], { input: '{"from_model":"a","to_model":"b"}' }).toString()
    expect(JSON.parse(out)).toEqual(JSON.parse(PRE_MODEL_SWITCH_ALLOW_OUTPUT))
  })
})
