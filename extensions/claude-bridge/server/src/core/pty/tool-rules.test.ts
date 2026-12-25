import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import type { PtySession } from '../types/pty'
import type { RuleFile } from './rule-files'

const state = vi.hoisted(() => ({ rules: [] as RuleFile[], broken: false }))
vi.mock('./rule-files', async (original) => ({
  ...(await original<typeof import('./rule-files')>()),
  syncedRules: (_hash: string, _cwd: string, reject?: (source: string, error: unknown) => void) => {
    if (state.broken) reject?.('rules/bad.md', new Error('Unsupported rule glob: {a}'))
    return state.rules
  },
}))
const { forgetGivenRules, withToolRules } = await import('./tool-rules')
const { codexCallContext } = await import('./codex-tool-limit')

let session: PtySession
const result = { content: [{ type: 'text', text: 'the file' }] }
const read = (context?: string, name = 'Read', file = '/work/src/a.ts') =>
  (withToolRules(session, { name, input: { file_path: file }, context }, result) as typeof result).content
    .slice(1)
    .map((block) => block.text)

beforeEach(() => {
  session = { id: 'chat', engine: 'codex', bearerHash: 'me', cwd: '/work' } as PtySession
  state.broken = false
  state.rules = [
    { name: 'always.md', owner: 'user', patterns: [], text: 'ALWAYS' },
    { name: 'ts.md', owner: 'project', patterns: ['src/**/*.ts'], text: 'Check with mcp__user-tools__Bash.' },
  ]
})
afterEach(() => clearHookNotices('chat'))

it('adds the rules for the touched file after the result, in the names of this engine', () => {
  expect(read()).toEqual(['# Rule for this file (project, rules/ts.md)\n\nCheck with mcp__bridge__Bash.'])
  expect(read(undefined, 'Edit')).toHaveLength(1)
  expect(read(undefined, 'Read', '/work/readme.md')).toEqual([])
  expect(read(undefined, 'Bash')).toEqual([])
})

it('gives a rule once in each model context', () => {
  expect(read('thread:0')).toHaveLength(1)
  expect(read('thread:0')).toEqual([])
  expect(read('child:0')).toHaveLength(1)
  // After a compaction the earlier text is gone.
  expect(read('thread:1')).toHaveLength(1)
  state.rules[1]!.text = 'CHANGED'
  expect(read('thread:1')).toEqual([expect.stringContaining('CHANGED')])
  // A return to an earlier prompt may have removed it.
  forgetGivenRules(session)
  expect(read('thread:1')).toHaveLength(1)
})

it('gives it every time when the call does not name its context', () => {
  expect([read(), read()]).toEqual([[expect.any(String)], [expect.any(String)]])
})

it('leaves a failed call and an engine with rule files of its own as they are', () => {
  const failed = { isError: true, content: [] }
  const call = { name: 'Read', input: { file_path: '/work/src/a.ts' }, context: 'thread:0' }
  expect(withToolRules(session, call, failed)).toBe(failed)
  expect(read('thread:0')).toHaveLength(1)
  for (const engine of ['claude', 'antigravity'] as const) {
    session = { ...session, engine }
    expect(withToolRules(session, call, result)).toBe(result)
  }
})

it('names a rule it cannot use in the chat', () => {
  state.broken = true
  read()
  expect(JSON.stringify(hookNoticeEntries('chat'))).toContain('Unsupported rule glob')
})

it('reads the context window of a call', () => {
  expect(codexCallContext({ _meta: { threadId: 't', windowId: 't:2' } })).toBe('t:2')
  expect(codexCallContext({ _meta: { threadId: 't' } })).toBeUndefined()
  expect(codexCallContext(undefined)).toBeUndefined()
})
