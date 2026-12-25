import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent = vi.hoisted(() => [] as Array<{ ws: unknown; msg: Record<string, unknown> }>)
vi.mock('./session-io', () => ({
  sendToClient: (ws: unknown, msg: Record<string, unknown>) => {
    sent.push({ ws, msg })
    return true
  },
}))
const authState = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('../engine/engine-auth', () => ({
  engineAuthState: authState.read,
  mainAgentRefusal: async () => null,
}))

import {
  broadcastAgentPreferences,
  MAIN_AGENT_UNREADABLE,
  sendAgentPreferences,
  SIGN_IN_STATE_UNREADABLE,
  type AgentWsDeps,
} from './session-ws-agent'

const AUTH = { claude: { signedIn: true } }
const runtime = (() => ({})) as unknown as NonNullable<AgentWsDeps['runtime']>
const ws = { id: 'socket' } as never
const last = () => sent.at(-1)!.msg

beforeEach(() => {
  sent.length = 0
  authState.read.mockReset().mockResolvedValue(AUTH)
})

describe("the user's main agent when its setting cannot be read", () => {
  it('answers an open selector with the last confirmed choice and says the read failed', async () => {
    const read = vi.fn().mockResolvedValueOnce('codex').mockRejectedValue(new Error('EIO'))
    const deps = { runtime, getDefaultEngine: read }

    await sendAgentPreferences(ws, 'token-a', deps)
    expect(last()).toMatchObject({ type: 'agent:preferences', defaultEngine: 'codex', auth: AUTH })
    expect(last().error).toBeUndefined()

    await sendAgentPreferences(ws, 'token-a', deps)
    expect(last()).toMatchObject({ defaultEngine: 'codex', auth: AUTH, error: MAIN_AGENT_UNREADABLE })
    expect(Array.isArray(last().engines)).toBe(true)
  })

  it('names no engine at all when none was ever confirmed, instead of Claude', async () => {
    const deps = { runtime, getDefaultEngine: vi.fn().mockRejectedValue(new Error('EIO')) }

    await sendAgentPreferences(ws, 'token-never-read', deps)
    expect(sent).toHaveLength(1)
    expect(last()).toMatchObject({ type: 'agent:preferences', error: MAIN_AGENT_UNREADABLE })
    expect('defaultEngine' in last()).toBe(false)

    await broadcastAgentPreferences(new Map([['token-never-read', new Set([ws])]]), deps)
    expect('defaultEngine' in last()).toBe(false)
    expect(last()).toMatchObject({ auth: AUTH, error: MAIN_AGENT_UNREADABLE })
  })

  it('keeps an Antigravity user on Antigravity in a broadcast after a failed read', async () => {
    const read = vi.fn().mockResolvedValueOnce('antigravity').mockRejectedValue(new Error('EIO'))
    const deps = { runtime, getDefaultEngine: read }
    const sockets = new Map([['token-b', new Set([ws])]])

    await broadcastAgentPreferences(sockets, deps)
    await broadcastAgentPreferences(sockets, deps)
    expect(sent.map((entry) => entry.msg.defaultEngine)).toEqual(['antigravity', 'antigravity'])
    expect(sent.map((entry) => entry.msg.error)).toEqual([undefined, MAIN_AGENT_UNREADABLE])
  })

  it('still names the main agent when only the sign-in state fails, and keeps a refusal text', async () => {
    authState.read.mockRejectedValue(new Error('codex is down'))
    const deps = { runtime, getDefaultEngine: vi.fn().mockResolvedValue('claude') }

    await sendAgentPreferences(ws, 'token-c', deps)
    expect(last()).toMatchObject({ defaultEngine: 'claude', error: SIGN_IN_STATE_UNREADABLE })
    expect('auth' in last()).toBe(false)

    await sendAgentPreferences(ws, 'token-c', deps, { error: 'Sign in to ChatGPT first' })
    expect(last()).toMatchObject({ defaultEngine: 'claude', error: 'Sign in to ChatGPT first' })
  })
})
