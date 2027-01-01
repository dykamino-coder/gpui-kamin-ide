import path from 'node:path'
import { vi } from 'vitest'

// The real createSession: only the PTY, the lookup of a transcript and its
// watcher are not there.

const h = vi.hoisted(() => ({
  spawn: vi.fn(() => ({ pid: 1, onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }), kill() {} })),
  /** Where the folders of the sessions are. */
  root: '',
  /** The folder a resume finds. */
  found: null as string | null,
  onConversationId: null as null | ((id: string) => void),
}))
export { h }

vi.mock('node-pty', () => ({
  spawn: h.spawn,
}))
vi.mock('./mcp-tasks', () => ({
  mcpIdentity: async () => ({ id: 'synthetic-endpoint', token: 'synthetic-endpoint-token' }),
  startMcpTaskDelivery: vi.fn(),
  settleMcpTask: vi.fn(async () => false),
  cancelEndedSessionTasks: vi.fn(async () => undefined),
  mcpTasks: { hasWorkingOwner: () => false },
}))
vi.mock('./session-settings', () => ({
  get SESSIONS_BASE() {
    return h.root
  },
  sanitizeDirName: () => 'cwd',
  writeSessionSettings: vi.fn(() => '{}'),
  writeSessionClaudeMd: vi.fn(),
  applySyncData: vi.fn(),
}))
vi.mock('./session-env', () => ({ buildSessionEnv: () => ({}), modelForResume: (s: string) => s }))
vi.mock('./session-plugin-args', () => ({ buildSessionClaudeArgs: () => [] }))
vi.mock('./session-resume-helpers', () => ({
  findOrRecreateSettingsDir: () => h.found,
  xbasename: (s: string) => path.basename(s),
  repairTranscriptForResume: vi.fn(),
  resolveNewestInChain: () => null,
  lastModelEntryForResume: () => null,
  lastEffortEntryForResume: () => null,
}))
vi.mock('./jsonl-watcher', () => ({
  JsonlWatcher: class {
    constructor(...args: unknown[]) {
      h.onConversationId = args[5] as (id: string) => void
    }
    start = vi.fn()
    stop = vi.fn()
  },
}))
vi.mock('./session-io', () => ({
  sendToClient: vi.fn(),
  publishSessionTitle: vi.fn(),
  resendSessionTitle: vi.fn(),
  writeInputToSession: vi.fn(),
  submitTextToSession: vi.fn(),
  resizeSessionTerminal: vi.fn(),
  attachStartupAutoResponder: vi.fn(),
  attachOutputDebounce: vi.fn(),
  clearInputThrottle: vi.fn(),
  closeTerminalQueue: vi.fn(),
}))
vi.mock('../proxy/native-mitm', () => ({ startNativeMitm: vi.fn() }))
vi.mock('../proxy/streaming-settings', () => ({ getStreamingSettings: async () => ({ enabled: false }) }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('./transcript-archive', () => ({ archiveTranscriptForSession: vi.fn(), dropArchivedTranscript: vi.fn() }))
