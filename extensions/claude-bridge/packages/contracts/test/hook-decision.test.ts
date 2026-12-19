import { describe, expect, it } from 'vitest'
import { foldDecisions, parseHookDecision, type HookOutcome } from '../hook-decision'

const ok = (stdout: unknown): HookOutcome => ({
  stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout),
  stderr: '',
  exitCode: 0,
  outcome: 'success',
})

describe('parseHookDecision', () => {
  it('reads every Claude Code field once, for any engine', () => {
    expect(parseHookDecision('PreToolUse', ok(''))).toEqual({ verdict: 'pass' })
    expect(parseHookDecision('PreToolUse', ok('plain text'))).toEqual({ verdict: 'pass' })
    expect(
      parseHookDecision(
        'PreToolUse',
        ok({
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            updatedInput: { command: 'wrap ls' },
            additionalContext: 'wrapped',
          },
        }),
      ),
    ).toEqual({ verdict: 'pass', updatedInput: { command: 'wrap ls' }, additionalContext: 'wrapped' })
    expect(
      parseHookDecision(
        'PreToolUse',
        ok({ hookSpecificOutput: { permissionDecision: 'ask', permissionDecisionReason: 'sure?' } }),
      ),
    ).toEqual({ verdict: 'ask', reason: 'sure?' })
    expect(parseHookDecision('PostToolUse', ok({ decision: 'block', reason: 'secret' }))).toEqual({
      verdict: 'deny',
      reason: 'secret',
    })
    expect(parseHookDecision('PostToolUse', ok({ hookSpecificOutput: { updatedToolOutput: 'masked' } }))).toEqual({
      verdict: 'pass',
      updatedOutput: 'masked',
    })
    expect(
      parseHookDecision('PostToolUse', ok({ hookSpecificOutput: { updatedMCPToolOutput: { content: [] } } })),
    ).toEqual({
      verdict: 'pass',
      updatedOutput: { content: [] },
    })
  })

  it('an exit 2 denies; a failure, invalid or unknown output gives no decision', () => {
    expect(parseHookDecision('PreToolUse', { ...ok(''), exitCode: 2, stderr: 'no\n' })).toEqual({
      verdict: 'deny',
      reason: 'no',
    })
    expect(parseHookDecision('PreToolUse', { ...ok(''), exitCode: 1, outcome: 'error' }).failed).toBe(
      'the hook failed (error)',
    )
    expect(parseHookDecision('PreToolUse', { ...ok(''), outcome: 'timeout' }).failed).toBe('the hook failed (timeout)')
    expect(parseHookDecision('PreToolUse', ok('{oops')).failed).toBe('invalid hook output')
    expect(parseHookDecision('PreToolUse', ok({ decision: 'maybe' })).failed).toBe('unknown hook decision')
    expect(parseHookDecision('PreToolUse', ok({ hookSpecificOutput: { updatedInput: 'x' } })).failed).toBe(
      'invalid updatedInput',
    )
    expect(parseHookDecision('PreToolUse', ok({ hookSpecificOutput: { hookEventName: 'PostToolUse' } })).failed).toBe(
      'unexpected hook event',
    )
  })
})

describe('foldDecisions', () => {
  it('deny over ask over pass; later changes win; contexts join; a required failure denies', () => {
    const folded = foldDecisions([
      { decision: { verdict: 'pass', updatedInput: { command: 'a' }, additionalContext: 'one' }, required: true },
      { decision: { verdict: 'ask', reason: 'confirm' }, required: true },
      { decision: { verdict: 'pass', updatedInput: { command: 'b' }, additionalContext: 'two' }, required: true },
    ])
    expect(folded).toEqual({
      verdict: 'ask',
      reason: 'confirm',
      updatedInput: { command: 'b' },
      additionalContext: 'one\n\ntwo',
    })
    expect(foldDecisions([{ decision: { verdict: 'deny', reason: 'x' }, required: false }]).verdict).toBe('deny')
    expect(foldDecisions([{ decision: { verdict: 'pass', failed: 'crashed' }, required: true }])).toEqual({
      verdict: 'deny',
      reason: 'crashed',
      failed: 'crashed',
    })
    expect(foldDecisions([{ decision: { verdict: 'pass', failed: 'crashed' }, required: false }]).verdict).toBe('pass')
  })
})
