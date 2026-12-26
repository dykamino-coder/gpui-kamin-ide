import { beforeEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

// A ChatGPT agent's tool limit is held at Bridge's MCP endpoint: the calling
// thread comes from the call's `_meta.threadId` (codex 0.177.3, checked on the
// real binary), its role from `thread/read`, and every agent above it counts.

const state = vi.hoisted(() => ({
  limits: undefined as Map<string, { allow?: string[]; deny: string[] }> | undefined,
  roles: {} as Record<string, string | null>,
  parents: {} as Record<string, string>,
  failRead: false,
  reads: 0,
  bound: true,
}))
vi.mock('../codex/agent-roles', () => ({ roleToolLimits: () => state.limits }))
vi.mock('./codex-bindings', () => ({
  codexBinding: () =>
    state.bound
      ? {
          agent: {
            conversationId: () => 'root',
            subagents: { parentOf: (id: string) => state.parents[id] },
            host: {
              rpc: {
                request: async (_method: string, { threadId }: { threadId: string }) => {
                  state.reads++
                  if (state.failRead) throw new Error('app-server gone')
                  return { thread: { id: threadId, agentRole: state.roles[threadId] ?? null } }
                },
              },
            },
          },
        }
      : undefined,
}))

const { codexToolLimit } = await import('./codex-tool-limit')
const session = { settingsDir: '/s' } as PtySession
const call = (threadId?: string) => (threadId ? { name: 'x', _meta: { threadId } } : { name: 'x' })

let n = 0
beforeEach(() => {
  // Fresh thread ids per test: roles are cached per thread.
  n++
  state.limits = new Map([
    ['reader', { allow: ['Read', 'Grep'], deny: [] }],
    ['careful', { deny: ['Write'] }],
  ])
  state.roles = { [`c${n}`]: 'reader', [`k${n}`]: 'careful', [`g${n}`]: null }
  state.parents = { [`c${n}`]: 'root', [`k${n}`]: 'root', [`g${n}`]: `c${n}` }
  state.failRead = false
  state.bound = true
})

it('leaves every call alone when no role of the chat has a limit', async () => {
  state.limits = undefined
  expect(await codexToolLimit(session, 'Bash', call())).toBeUndefined()
})

it("holds a child to its role's list, and the chat's own thread to none", async () => {
  expect(await codexToolLimit(session, 'Bash', call('root'))).toBeUndefined()
  expect(await codexToolLimit(session, 'Read', call(`c${n}`))).toBeUndefined()
  expect(await codexToolLimit(session, 'Bash', call(`c${n}`))).toBe(
    'The agent reader may not use Bash: its definition allows only Read, Grep.',
  )
  expect(await codexToolLimit(session, 'Write', call(`k${n}`))).toBe(
    'The agent careful may not use Write: its definition denies it.',
  )
  expect(await codexToolLimit(session, 'Bash', call(`k${n}`))).toBeUndefined()
})

it('holds an agent a limited child started to the same list, and reads each role once', async () => {
  const reads = state.reads
  expect(await codexToolLimit(session, 'Bash', call(`g${n}`))).toContain('The agent reader may not use Bash')
  expect(await codexToolLimit(session, 'Grep', call(`g${n}`))).toBeUndefined()
  expect(state.reads - reads).toBe(2)
})

it('refuses a call it cannot place while a limit exists, and never runs it unchecked', async () => {
  const refused = 'Bridge cannot tell which agent made this call'
  expect(await codexToolLimit(session, 'Read', call())).toContain(refused)
  expect(await codexToolLimit(session, 'Read', call('stranger'))).toContain(refused)
  state.failRead = true
  expect(await codexToolLimit(session, 'Read', call(`k${n}`))).toContain(refused)
  // A failed read is asked again: the thread is not taken as unlimited.
  state.failRead = false
  expect(await codexToolLimit(session, 'Write', call(`k${n}`))).toContain('denies it')
  state.bound = false
  expect(await codexToolLimit(session, 'Read', call(`c${n}`))).toContain(refused)
})
