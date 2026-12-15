import 'reflect-metadata'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { afterAll, afterEach, beforeEach, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from './antigravity-transcript'

const h = vi.hoisted(() => ({
  root: '',
  port: 0,
  watches: [] as string[],
  apiErrors: vi.fn(async () => {}),
  models: new Map<string, string>(),
  failEnter: false,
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
// Изолируем индексирование DuckDB; реальные проекция, PTY, relay, шлюз MCP и маршрут хуков.
vi.mock('./session-jsonl-wiring', () => ({
  attachSessionJsonlWatcher: (_s: unknown, _c: unknown, _t: unknown, hooks: { fixedTranscript: string }) =>
    h.watches.push(hooks.fixedTranscript),
}))

let root = ''
const sessions: PtySession[] = []
const servers: http.Server[] = []
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-agy-'))
  h.root = root
  h.watches.length = 0
  h.failEnter = false
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', root)
  // Общий дом сервера (в образе — отдельный том /home/bridge/.antigravity).
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(root, 'antigravity-home'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  // Pure transcript/quota tests have no runtime sessions to remove. Avoid
  // importing the entire server in their teardown (and charging its cold
  // transform time to the cleanup hook).
  if (sessions.length) usedRoots.push(root)
  const core = sessions.length ? await import('./session-core') : null
  for (const session of sessions.splice(0)) {
    session.outputDebounce?.dispose()
    core!.sessions.delete(session.id)
    if (session.state !== 'exited') {
      const exit = new Promise<void>((resolve) => session.pty.onExit(() => resolve()))
      session.pty.kill()
      await exit
    }
  }
  await closeServers()
  ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
  ;(await import('./antigravity-catalog')).resetAntigravityModelsForTests()
  ;(await import('./antigravity-usage')).resetAntigravityUsageForTests()
  ;(await import('./antigravity-default-model')).resetAntigravityDefaultModelForTests()
  h.models.clear()
  vi.unstubAllEnvs()
  removeRoot()
}, 60_000)

// Windows: the fake runs its hooks with `exec(..., { windowsHide: true })`, so
// each relay gets its own hidden console. Killing the fake's pseudo console
// does not reach them, and a relay cut off mid-hook stays with the session
// folder as its working directory, which then cannot be removed. On Linux the
// pty's process group ends them. The teardown therefore ends the processes
// started from this test's own folder (their command line names it): at once
// when they hold the folder, otherwise after the file.
// A relay that is not in the way of the removal is ended once, after the file.
const usedRoots: string[] = []

function removeRoot() {
  const remove = (maxRetries: number) => fs.rmSync(root, { recursive: true, force: true, maxRetries, retryDelay: 100 })
  try {
    remove(10)
    return
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EBUSY') throw error
  }
  endProcessesStartedFrom([root])
  remove(20)
}

function endProcessesStartedFrom(roots: readonly string[]) {
  if (process.platform !== 'win32' || !roots.length) return
  const list = roots.map((r) => `'${r.replace(/'/g, "''")}'`).join(',')
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `$roots = @(${list}); Get-CimInstance Win32_Process | Where-Object { $c = $_.CommandLine; $_.ProcessId -ne $PID -and $c -and ($roots | Where-Object { $c.Contains($_) }) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`,
    ],
    { windowsHide: true, timeout: 30_000 },
  )
}

afterAll(() => endProcessesStartedFrom(usedRoots.splice(0)), 60_000)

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

export { h, root, sessions, servers, files, rows, chat, stepLine, project, closeServers }
