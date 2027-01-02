import { vi } from 'vitest'

/** The sessions of KaminADE as an extension sees them (`kaminide.sessions`). */
const k = vi.hoisted(() => ({
  sessions: [] as any[],
  active: undefined as any,
  activeListener: undefined as undefined | ((s: any) => void),
  sessionsListener: undefined as undefined | ((e: any) => void),
  created: 0,
  /** The program activates a session it creates before the caller hears back. */
  activateOnCreate: false,
}))
export { k }

/** An open session without a folder. */
export const session = (id: string, name: string, lastOpened: number) =>
  ({ id, name, projectId: 'none', open: true, lastOpened, createdAt: 0, metadata: {} })

/** The program starts with these sessions; the first is active. */
export function startWith(...sessions: ReturnType<typeof session>[]): void {
  Object.assign(k, { sessions, active: sessions[0], created: 0, activateOnCreate: false })
}

vi.mock('kaminide', () => {
  const sessions = {
    get active() { return k.active },
    get all() { return k.sessions },
    projects: [
      { id: 'none', folderPath: null },
      { id: 'work', folderPath: '/work' },
    ],
    updateSession: vi.fn(async (id: string, patch: { name?: string; metadata?: Record<string, unknown> }) => {
      const s = k.sessions.find((x) => x.id === id)
      if (s) Object.assign(s, { ...(patch.name ? { name: patch.name } : {}), metadata: { ...s.metadata, ...patch.metadata } })
      return s
    }),
    setActiveSession: vi.fn((id: string) => {
      k.active = k.sessions.find((x) => x.id === id)
      k.activeListener?.(k.active)
    }),
    createSession: vi.fn(async (opts: { projectId?: string } = {}) => {
      const s = { id: `native-${++k.created}`, name: 'New', projectId: opts.projectId ?? 'none', open: true, lastOpened: 0, createdAt: 0, metadata: {} }
      k.sessions.push(s)
      if (k.activateOnCreate) sessions.setActiveSession(s.id)
      return s
    }),
    onDidChangeActiveSession: (fn: (s: any) => void) => {
      k.activeListener = fn
      return { dispose() {} }
    },
    onDidChangeSessions: (fn: (e: any) => void) => {
      k.sessionsListener = fn
      return { dispose() {} }
    },
  }
  return { sessions }
})
