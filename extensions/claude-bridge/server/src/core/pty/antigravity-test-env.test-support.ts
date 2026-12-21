import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterEach, beforeEach, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from './antigravity-transcript'
import { stopRecordedRelays } from '../../../test-support/fake-relays'

const h = vi.hoisted(() => ({
  // Import-time MCP paths must already be absolute, before beforeEach runs.
  root: process.env.USERPROFILE || process.env.HOME || '',
  port: 0,
  watches: [] as string[],
  apiErrors: vi.fn(async () => {}),
  models: new Map<string, string>(),
  failEnter: false,
  afterSpawn: undefined as ((pty: import('node-pty').IPty) => void) | undefined,
}))
vi.mock('./pty-launch', async (original) => {
  const real = await original<typeof import('./pty-launch')>()
  return {
    ...real,
    spawnInteractivePty: async (...args: Parameters<typeof real.spawnInteractivePty>) => {
      const pty = await real.spawnInteractivePty(...args)
      const write = pty.write.bind(pty)
      pty.write = (data) => {
        if (h.failEnter && data === '\r') throw new Error('injected Enter failure')
        write(data)
      }
      h.afterSpawn?.(pty)
      return pty
    },
  }
})
// The model picked in a chat, kept in memory (the real store is the server's data dir).
vi.mock('./model-selection', () => ({
  readModelSelection: (id: string) => (h.models.has(id) ? { model: h.models.get(id)!, at: '' } : null),
  rememberModelSelection: (id: string, model: string) => h.models.set(id, model),
  // The pick-versus-answer rule itself is covered in model-selection.test.ts.
  modelForResumeWithSelection: (id: string, answered: { model: string } | null) =>
    h.models.get(id) ?? answered?.model ?? null,
}))
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => h.root }, homedir: () => h.root }
})
vi.mock('../config', () => ({
  config: {
    get port() {
      return h.port
    },
  },
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), infoLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('../stats/api-errors', async (original) => ({
  ...(await original<typeof import('../stats/api-errors')>()),
  recordApiError: h.apiErrors,
}))
vi.mock('./session-env', () => ({ buildInteractiveEnv: () => ({ ...process.env }) }))
vi.mock('../stats/database/lifecycle', async (original) => ({
  ...(await original<typeof import('../stats/database/lifecycle')>()),
  getDataDir: () => path.join(h.root, 'data'),
}))
// Изолируем индексирование DuckDB; реальные проекция, PTY, relay, шлюз MCP и маршрут хуков.
vi.mock('./session-jsonl-wiring', () => ({
  attachSessionJsonlWatcher: (_s: unknown, _c: unknown, _t: unknown, hooks: { fixedTranscript: string }) =>
    h.watches.push(hooks.fixedTranscript),
}))

let root = ''
const sessions: PtySession[] = []
const exits = new WeakMap<PtySession, Promise<void>>()
const servers: http.Server[] = []
let activeCase: Promise<void> | undefined

// Vitest's timeout does not cancel the callback. Finish it before replacing
// root, watches and sessions, otherwise a late resume uses the next case's home.
function runFixtureCase(body: () => Promise<void>) {
  activeCase = body()
  return activeCase
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-'))
  h.root = root
  h.watches.length = 0
  h.failEnter = false
  h.afterSpawn = undefined
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', root)
  // Общий дом сервера (в образе — отдельный том /home/bridge/.antigravity).
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(root, 'antigravity-home'))
})
afterEach(async () => {
  await activeCase?.catch(() => {})
  activeCase = undefined
  vi.restoreAllMocks()
  // Pure transcript/quota tests have no runtime sessions to remove. Avoid
  // importing the entire server in their teardown (and charging its cold
  // transform time to the cleanup hook).
  const core = sessions.length ? await import('./session-core') : null
  for (const session of sessions.splice(0)) {
    session.outputDebounce?.dispose()
    if (session.state !== 'exited') {
      session.pty.kill()
      await exits.get(session)
    }
    core!.sessions.delete(session.id)
  }
  await stopRecordedRelays(root)
  await closeServers()
  ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
  ;(await import('./antigravity-catalog')).resetAntigravityModelsForTests()
  ;(await import('./antigravity-usage')).resetAntigravityUsageForTests()
  ;(await import('./antigravity-default-model')).resetAntigravityDefaultModelForTests()
  h.models.clear()
  vi.unstubAllEnvs()
  // ConPTY can still hold the cwd and relay cleanup can finish during removal on Linux.
  await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 50 })
}, 60_000)

async function closeServers() {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

/** Every file under `dir`, for leak checks. */
const files = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true, recursive: true }).flatMap((entry) => {
        const file = path.join(entry.parentPath, entry.name)
        return entry.isFile() ? [file] : []
      })
    : []

const rows = (file: string) =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
/** The chat's entries, without the usage bookkeeping lines. */
const chat = (file: string) =>
  rows(file).filter((row) => !['api_usage', 'engine_cost', 'engine_context'].includes(String(row.subtype)))

/** A transcript.jsonl line as agy 1.5.20 writes it (invented content); each
 *  line is the next step unless `step_index` is given. */
let nextStep = 0
const stepLine = (type: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    step_index: nextStep++,
    source: 'MODEL',
    type,
    status: 'DONE',
    created_at: '2026-12-01T00:00:00Z',
    ...extra,
  }) + '\n'

const project = (lines: string) => {
  const input = path.join(root, '.system_generated', 'logs', 'transcript.jsonl'),
    output = path.join(root, 'projected.jsonl')
  fs.mkdirSync(path.dirname(input), { recursive: true })
  fs.writeFileSync(input, lines)
  const diagnostic = vi.fn()
  new AntigravityTranscript(input, output, 'native', diagnostic).drain()
  return { rows: rows(output), diagnostic }
}

export { h, root, sessions, exits, servers, files, rows, chat, stepLine, project, closeServers, runFixtureCase }
