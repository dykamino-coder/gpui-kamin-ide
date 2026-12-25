import { beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ values: [] as unknown[], setters: [] as ReturnType<typeof vi.fn>[], i: 0 }))
vi.mock('preact/jsx-runtime', () => ({
  Fragment: 'fragment',
  jsx: (type: unknown, props: unknown) => ({ type, props }),
  jsxs: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/jsx-dev-runtime', () => ({
  Fragment: 'fragment',
  jsxDEV: (type: unknown, props: unknown) => ({ type, props }),
}))
vi.mock('preact/compat', () => ({
  useState: (initial: unknown) => {
    const i = state.i++
    if (!(i in state.values)) state.values[i] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    state.setters[i] ??= vi.fn((next: unknown) => {
      state.values[i] = next
    })
    return [state.values[i], state.setters[i]]
  },
}))
vi.mock('preact', () => ({ Fragment: 'fragment' }))
vi.mock('preact/hooks', () => ({ useEffect: vi.fn() }))
vi.mock('../shared', () => ({ Card: 'card', SectionHeader: 'section-header' }))
vi.mock('./engine', () => ({ EngineBadge: 'engine-badge', asEngine: (engine: string) => engine }))
vi.mock('./pty-groups', () => ({
  groupPtySessions: (sessions: unknown[]) => [
    {
      key: 'u',
      name: 'u',
      sessions,
      userMessages: 0,
      assistantMessages: 0,
      mcpCallCount: 0,
      contextTokens: 0,
      totalTokens: 0,
      cpuPercent: null,
      memBytes: null,
      lastActivity: Date.now(),
    },
  ],
}))
vi.mock('../../services/api-client', () => ({ api: { killSession: vi.fn(async () => undefined) } }))
import { api } from '../../services/api-client'
import { asked } from '../../signals/ask'
import { ActivePtySessions } from './ActivePtySessions'

type Node = { type: unknown; props: Record<string, unknown> & { children?: unknown } }
function nodes(tree: unknown, out: Node[] = []): Node[] {
  if (Array.isArray(tree)) for (const child of tree) nodes(child, out)
  else if (tree && typeof tree === 'object' && 'props' in tree) {
    out.push(tree as Node)
    nodes((tree as Node).props.children, out)
    for (const value of Object.values((tree as Node).props))
      if (value && typeof value === 'object' && value !== (tree as Node).props.children) nodes(value, out)
  }
  return out
}
const text = (node: unknown): string =>
  Array.isArray(node)
    ? node.map(text).join('')
    : node && typeof node === 'object' && 'props' in node
      ? text((node as Node).props.children)
      : node == null || node === false
        ? ''
        : String(node)

const session = {
  id: '046ed747-aaaa-bbbb-cccc-000000000000',
  sessionTitle: 'One Word Reply Test',
  userName: 'u',
  tokenId: 't',
  engine: 'claude',
  cwd: '/w',
  state: 'running',
  createdAt: new Date().toISOString(),
  lastActivityAt: new Date().toISOString(),
  mcpCallCount: 0,
  inputCount: 0,
  mcpInitialized: true,
  conversationId: 'logical-conversation',
  duplicateSessionIds: ['other-session'],
} as never
const render = () => {
  state.i = 0
  return nodes(ActivePtySessions({ sessions: [session] }))
}

beforeEach(() => {
  state.values = []
  state.setters = []
  vi.mocked(api.killSession).mockClear()
})

it('Kill names the session in its question and kills only on agreement', async () => {
  // Expand the user's group.
  const toggle = render().find((n) => n.type === 'button' && n.props['aria-expanded'] === false)!
  ;(toggle.props.onClick as () => void)()
  const answer = async (agreed: boolean) => {
    const button = render().find((n) => n.type === 'button' && text(n) === 'Kill')!
    ;(button.props.onClick as () => void)()
    expect(asked.value!.text).toContain('One Word Reply Test')
    asked.value!.answer(agreed)
    await new Promise((resolve) => setTimeout(resolve))
  }
  await answer(false)
  expect(api.killSession).not.toHaveBeenCalled()
  await answer(true)
  expect(api.killSession).toHaveBeenCalledWith(session.id)
})

it('identifies duplicate owners of the same conversation', () => {
  const toggle = render().find((n) => n.type === 'button' && n.props['aria-expanded'] === false)!
  ;(toggle.props.onClick as () => void)()
  const rows = render()
  expect(rows.some((n) => n.props.title === 'logical-conversation')).toBe(true)
  expect(rows.some((n) => text(n) === '⚠ Duplicate conversation' && n.props.title === 'other-session')).toBe(true)
})

it('says that nothing runs only when the server told so', () => {
  const draw = (known: boolean, failed: boolean) => {
    state.i = 0
    return nodes(ActivePtySessions({ sessions: [], known, failed, retry: () => {} }))
  }
  const shows = (tree: Node[], words: string) => tree.some((node) => text(node) === words)
  const lost = (tree: Node[]) => tree.some((node) => node.props.what === 'the sessions')
  expect(shows(draw(true, false), 'No active sessions')).toBe(true)
  expect(shows(draw(false, false), 'Loading…')).toBe(true)
  expect(shows(draw(false, true), 'No active sessions')).toBe(false)
  expect(lost(draw(false, true))).toBe(true)
  // A list that was shown once stays when a later request fails.
  expect(lost(draw(true, true))).toBe(false)
})
