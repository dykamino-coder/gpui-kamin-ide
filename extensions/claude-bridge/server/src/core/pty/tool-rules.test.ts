import type * as http from 'node:http'
import { Readable } from 'node:stream'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clearHookNotices, hookNoticeEntries } from '../hooks/hook-notices'
import { LiveView } from '../proxy/mitm-live-view'
import type { NativeMitmOptions } from '../proxy/mitm-options'
import { readRequestBody } from '../proxy/mitm-request-body'
import type { PtySession } from '../types/pty'
import { claudeCallContext, noteToolContext } from './claude-call-context'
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
const read = (context?: string | Set<string>, name = 'Read', file = '/work/src/a.ts') =>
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
  expect(read()).toEqual([
    expect.stringMatching(
      /^# Rule for this file \[[0-9a-f]{12}\] \(project, rules\/ts\.md\)\n\nCheck with mcp__bridge__Bash\.$/,
    ),
  ])
  expect(read(undefined, 'Edit')).toHaveLength(1)
  expect(read(undefined, 'Read', '/work/readme.md')).toEqual([])
  expect(read(undefined, 'Bash')).toEqual([])
})

it.each(['claude', 'codex'] as const)('includes rules with one visible Bash file on %s', (engine) => {
  session.engine = engine
  const run = (command: string, text = 'source') =>
    (
      withToolRules(
        session,
        { name: 'Bash', input: { command } },
        { content: [{ type: 'text', text }] },
      ) as typeof result
    ).content
  expect(run('cat src/a.ts')).toHaveLength(2)
  expect(run('cat "src/a b.ts"')).toHaveLength(2)
  expect(run('cat src/a.ts', '')).toHaveLength(1)
  for (const cmd of ['cat src/a.ts | head', 'cat src/a.ts src/b.ts', 'cat src/a.ts > out', 'cat src/*.ts'])
    expect(run(cmd)).toHaveLength(1)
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

it('leaves a failed call and an engine that brings these rules itself as they are', () => {
  const failed = { isError: true, content: [] }
  const call = { name: 'Read', input: { file_path: '/work/src/a.ts' }, context: 'thread:0' }
  expect(withToolRules(session, call, failed)).toBe(failed)
  expect(read('thread:0')).toHaveLength(1)
  session = { ...session, engine: 'antigravity' }
  expect(withToolRules(session, call, result)).toBe(result)
})

/** One answer of Claude: the request before it carries `context`, and it calls `ids`. */
async function answer(context: string, ...ids: string[]): Promise<void> {
  const request = Object.assign(Readable.from([Buffer.from(context.slice(0, 40)), Buffer.from(context.slice(40))]), {
    method: 'POST',
    url: '/v1/messages',
    headers: {},
  })
  const body = await readRequestBody(request as unknown as http.IncomingMessage, 'chat')
  await new globalThis.Response(body.upstream as ReadableStream).text()
  const onToolUse = (id: string, rules: Set<string>) => noteToolContext(session, id, rules)
  const view = new LiveView(
    { onToolUse, onEntryUpdate: () => {} } as unknown as NativeMitmOptions,
    undefined,
    false,
    body.rules,
  )
  const blocks = ids.map((id, index) => ({
    type: 'content_block_start',
    index,
    content_block: { type: 'tool_use', id, name: 'Read', input: {} },
  }))
  for (const event of blocks) view.write(Buffer.from(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`))
  view.end()
  await new Promise((resolve) => setImmediate(resolve))
}
const claudeRead = (id: string) => read(claudeCallContext({ _meta: { 'claudecode/toolUseId': id } }, session))

it('gives Claude a rule once for as long as its request carries it', async () => {
  session = { ...session, engine: 'claude' }
  await answer('{"messages":[]}', 'a', 'b')
  const [rule] = claudeRead('a')
  expect(rule).toContain('Check with mcp__user-tools__Bash.')
  expect(claudeRead('b')).toEqual([]) // the same answer called both
  const carried = JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'tool_result', content: rule }] }] })
  await answer(carried, 'c')
  expect(claudeRead('c')).toEqual([])
  // A compaction, a return to an earlier prompt, a child agent: a request without it.
  await answer('{"messages":["summary"]}', 'd')
  expect(claudeRead('d')).toHaveLength(1)
  state.rules[1]!.text = 'CHANGED'
  await answer(carried, 'e')
  expect(claudeRead('e')).toEqual([expect.stringContaining('CHANGED')])
  // Live answers are off: the proxy saw nothing.
  expect(claudeRead('unknown')).toHaveLength(1)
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
