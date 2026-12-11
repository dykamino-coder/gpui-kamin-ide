import 'reflect-metadata'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EngineLaunch } from './engine-driver'
import type { PtySession } from '../types/pty'
import { AntigravityTranscript } from './antigravity-transcript'
import { isEngineUsageLine, isUsagelessItemLine, lineEngine } from '../../shared/engine-accounting'
import { ANTIGRAVITY_STEP_TYPES, bridgeToolName, stepKind } from './antigravity-steps'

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
  usedRoots.push(root)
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

describe('Antigravity quota in the chat limits row', () => {
  // The shape agy 1.5.21 answered live (02.12); the numbers are invented.
  const answer = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Usage for Gemini models.\nModels within this group: Gemini 4 Neon, Gemini 4 Carbon',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.9,
                reset_time: '12/08/2026 07:19:28',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.25,
                reset_time: '12/02/2026 12:00:46',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5, GPT-OSS 120B',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 1,
                reset_time: '01/01/1970 00:00:00',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 1,
                reset_time: '01/01/1970 00:00:00',
              },
            ],
          },
        ],
      },
    },
  })

  it("shows the windows of the chat model's group as the 5h and 7d limits", async () => {
    const { agyUsageWindows, parseAgyBuckets } = await import('./antigravity-usage')
    const buckets = parseAgyBuckets(answer)
    // The group is the one whose description names the chat's model family.
    expect(agyUsageWindows(buckets, 'Gemini 4 Carbon')).toEqual([
      { id: 'seven_day', label: 'Gemini Models weekly', percent: 10, resetsAt: '2026-12-08T07:19:28.000Z' },
      { id: 'five_hour', label: 'Gemini Models 5h', percent: 75, resetsAt: '2026-12-02T12:00:46.000Z' },
    ])
    // agy also runs Claude and GPT models: their own buckets; a window not started has no reset.
    expect(agyUsageWindows(buckets, 'claude opus 5.5')).toEqual([
      { id: 'seven_day', label: 'Claude and GPT models weekly', percent: 0, resetsAt: null },
      { id: 'five_hour', label: 'Claude and GPT models 5h', percent: 0, resetsAt: null },
    ])
  })

  it('drops the mode command agy put before a request only when the step names it a command', async () => {
    const { userRequest } = await import('./antigravity-steps')
    const wrap = (text: string, extra = '') => `<USER_REQUEST>\n${text}\n</USER_REQUEST>${extra}`
    const meta = '\n<ADDITIONAL_METADATA>/plan is a [Slash Command]</ADDITIONAL_METADATA>'
    expect(userRequest(wrap('/plan sketch it', meta), ['/plan'])).toBe('sketch it')
    // The user's own words starting the same way stay: the step does not call it a command.
    expect(userRequest(wrap('/plan sketch it'), ['/plan'])).toBe('/plan sketch it')
    // Nothing is a mode command unless the engine names it one.
    expect(userRequest(wrap('/plan sketch it', meta))).toBe('/plan sketch it')
  })

  it('shows no window for a model no group names, never another group’s', async () => {
    const { agyUsageWindows, parseAgyBuckets } = await import('./antigravity-usage')
    const buckets = parseAgyBuckets(answer)
    expect(agyUsageWindows(buckets, 'Gemini 5 Future')).toEqual([])
    expect(agyUsageWindows(buckets, 'gemini-4-carbon-medium')).toEqual([])
    expect(agyUsageWindows(buckets, null)).toEqual([])
  })
})

describe('Antigravity transcript projection', () => {
  const project = (lines: string) => {
    const input = path.join(root, '.system_generated', 'logs', 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.mkdirSync(path.dirname(input), { recursive: true })
    fs.writeFileSync(input, lines)
    const diagnostic = vi.fn()
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    return { rows: rows(output), diagnostic }
  }

  it.each(['own step', 'other step', 'outside', 'missing', 'unsupported', 'oversized', 'linked step', 'linked file'])(
    'preserves native image media only from its conversation step: %s',
    (kind) => {
      const step = path.join(root, '.system_generated', 'steps', '44')
      fs.mkdirSync(step, { recursive: true })
      const file = kind === 'outside' ? path.join(root, 'private.png') : path.join(step, 'media_0.png')
      if (kind !== 'missing')
        fs.writeFileSync(file, kind === 'oversized' ? Buffer.alloc(4 * 1024 * 1024 + 1) : Buffer.from('native-image'))
      if (kind === 'linked step') {
        const target = path.join(root, 'outside-step')
        fs.renameSync(step, target)
        fs.symlinkSync(target, step, 'junction')
      } else if (kind === 'linked file') {
        const target = path.join(root, 'private.png')
        fs.renameSync(file, target)
        fs.symlinkSync(target, file)
      }
      const { rows: out, diagnostic } = project(
        stepLine('GENERIC', {
          step_index: kind === 'other step' ? 45 : 44,
          content: 'image result',
          media: [
            {
              mime_type: kind === 'unsupported' ? 'text/plain' : 'image/png',
              uri: pathToFileURL(file).href,
            },
          ],
        }),
      )
      if (kind === 'missing') {
        // A native step can arrive before its media file; leave it pending
        // instead of committing an irreversible text-only replacement.
        expect(out).toEqual([])
        return
      }
      const content = out.at(-1).message.content[0].content
      expect(content[0]).toEqual({ type: 'text', text: 'image result' })
      if (kind === 'own step' || kind === 'oversized') {
        expect(content[1]).toEqual({
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/png',
            data: (kind === 'oversized' ? Buffer.alloc(4 * 1024 * 1024 + 1) : Buffer.from('native-image')).toString(
              'base64',
            ),
          },
        })
        expect(diagnostic).not.toHaveBeenCalled()
      } else {
        expect(content[1]).toEqual({ type: 'text', text: 'Native tool media unavailable in the conversation journal.' })
        expect(diagnostic).toHaveBeenCalled()
      }
    },
  )

  it('maps a turn: user text, thinking, text, tool calls with their results and the response tokens', () => {
    const { rows: out } = project(
      stepLine('USER_INPUT', { source: 'USER_EXPLICIT', content: 'Read two files' }) +
        stepLine('PLANNER_RESPONSE', {
          model: 'invented-model',
          thinking: 'plan',
          content: 'Reading',
          input_tokens: 100,
          cache_read_tokens: 40,
          output_tokens: 7,
          tool_calls: [
            { name: 'view_file', args: { AbsolutePath: '/w/a.txt' } },
            { name: 'run_command', args: { CommandLine: 'false' } },
          ],
        }) +
        stepLine('VIEW_FILE', { content: 'alpha' }) +
        stepLine('RUN_COMMAND', { status: 'ERROR', error: 'failed', exit_code: 1 }) +
        stepLine('PLANNER_RESPONSE', { content: 'Done' }),
    )
    expect(out.map((r) => [r.type, r.subtype ?? null])).toEqual([
      ['user', null],
      ['assistant', null],
      ['system', 'api_usage'],
      ['user', null],
      ['user', null],
      ['assistant', null],
    ])
    expect(out[0].message.content).toEqual([{ type: 'text', text: 'Read two files' }])
    const [thinking, text, view, run] = out[1].message.content
    expect([thinking, text]).toEqual([
      { type: 'thinking', thinking: 'plan' },
      { type: 'text', text: 'Reading' },
    ])
    expect(view).toMatchObject({ type: 'tool_use', name: 'view_file', input: { AbsolutePath: '/w/a.txt' } })
    expect(out[3].message.content[0]).toEqual({ type: 'tool_result', tool_use_id: view.id, content: 'alpha' })
    expect(out[4].message.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: run.id,
      content: 'failed\nExit code: 1',
      is_error: true,
    })
    expect(out[2]).toMatchObject({
      engine: 'antigravity',
      model: 'invented-model',
      usage: { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 7 },
    })
    expect(isEngineUsageLine(out[2])).toBe(true)
    expect(isUsagelessItemLine(out[1])).toBe(true)
    expect(out[1].message.model).toBe('invented-model')
    // Usage hangs off the chain: the next entry follows the response, not the usage line.
    expect(out[3].parentUuid).toBe(out[1].uuid)
    expect(out.every((r) => lineEngine(r) === 'antigravity' && r.timestamp === '2026-12-01T00:00:00Z')).toBe(true)
  })

  it('reads a turn shaped like a live agy 1.5.20 one: wrapped request, encoded args, GENERIC result', () => {
    const { rows: out } = project(
      stepLine('USER_INPUT', {
        source: 'USER_EXPLICIT',
        content:
          '<USER_REQUEST>\nList the files\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: x.\n</ADDITIONAL_METADATA>',
      }) +
        stepLine('PLANNER_RESPONSE', {
          input_tokens: 9000,
          cache_read_tokens: 0,
          output_tokens: 80,
          tool_calls: [
            {
              name: 'run_command',
              args: { CommandLine: '"ls -a"', WaitMsBeforeAsync: '5000', BypassSandbox: 'true', Raw: 'not json' },
            },
          ],
        }) +
        stepLine('GENERIC', {
          content:
            'Created At: 2026-12-01T00:00:01Z\nCompleted At: 2026-12-01T00:00:02Z\nCommand exited with code 0.\n\nCommand output:\na.txt\n',
        }),
    )
    expect(out[0].message.content).toEqual([{ type: 'text', text: 'List the files' }])
    expect(out[1].message.content[0].input).toEqual({
      CommandLine: 'ls -a',
      WaitMsBeforeAsync: 5000,
      BypassSandbox: true,
      Raw: 'not json',
    })
    expect(out[3].message.content[0]).toMatchObject({
      tool_use_id: out[1].message.content[0].id,
      content: 'Command exited with code 0.\n\nCommand output:\na.txt\n',
    })
  })

  it('places every actionable step type of agy 1.5.24 and shows an unknown one as an unsupported step', () => {
    for (const type of ANTIGRAVITY_STEP_TYPES.filter((type) => type !== 'UNSPECIFIED')) {
      fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
      fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
      const { rows: out, diagnostic } = project(stepLine(type, { content: `body of ${type}` }))
      const kind = stepKind(type)
      expect(diagnostic, type).not.toHaveBeenCalled()
      if (kind === 'silent') expect(out, type).toEqual([])
      else if (kind === 'user')
        expect(
          out.map((r) => r.type),
          type,
        ).toEqual(['user'])
      else if (kind === 'planner')
        expect(
          out.map((r) => r.type),
          type,
        ).toEqual(['assistant'])
      else if (kind === 'compact') {
        expect(out[0], type).toMatchObject({ subtype: 'compact_boundary' })
        // The summary agy continues from: collapsed like Claude's.
        expect(out[1], type).toMatchObject({ type: 'user', isCompactSummary: true, isMeta: true })
      } else if (kind === 'context')
        // Context for the model: in the journal, hidden in the chat like Claude's meta lines.
        expect(out, type).toMatchObject([
          { type: 'user', isMeta: true, message: { content: [{ text: `${type}: body of ${type}` }] } },
        ])
      else if (kind === 'error')
        expect(out[0], type).toMatchObject({ type: 'system', level: 'error', content: `body of ${type}` })
      else {
        // A tool step without a call shows as its own tool card with its result.
        expect(kind, type).toBe('tool')
        expect(out[0].message.content[0], type).toMatchObject({ type: 'tool_use', name: type.toLowerCase() })
        expect(out[1].message.content[0], type).toMatchObject({ type: 'tool_result', content: `body of ${type}` })
      }
      expect(JSON.stringify(out), type).not.toContain('unsupported')
    }
    fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
    fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
    // An unknown type is likeliest a new tool: a visible card marked unsupported.
    // An unknown status may be a new intermediate one: the step waits for a final line.
    const { rows: out, diagnostic } = project(
      stepLine('NEW_GOOGLE_STEP', { content: 'new body' }) + stepLine('VIEW_FILE', { status: 'NEW_STATUS' }),
    )
    expect(out.map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'unsupported step NEW_GOOGLE_STEP' },
      { type: 'tool_result', content: 'new body' },
    ])
    expect(diagnostic.mock.calls).toEqual([['unknown step type NEW_GOOGLE_STEP'], ['unknown step status NEW_STATUS']])
  })

  it('keeps the unspecified enum sentinel visible instead of treating it as bookkeeping', () => {
    const { rows: out, diagnostic } = project(stepLine('UNSPECIFIED', { content: 'unclassified content' }))
    expect(out.map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'unsupported step UNSPECIFIED' },
      { type: 'tool_result', content: 'unclassified content' },
    ])
    expect(diagnostic).toHaveBeenCalledWith('unknown step type UNSPECIFIED')
  })

  it('pairs a result only with a call its response made earlier, by step_index', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', { step_index: 5, tool_calls: [{ name: 'view_file', args: {} }] }) +
        // Written late, but a step from before the response: not this call's result.
        stepLine('VIEW_FILE', { step_index: 4, content: 'older' }) +
        stepLine('VIEW_FILE', { step_index: 6, content: 'newer' }),
    )
    const call = out[0].message.content[0]
    expect(out.slice(1).map((r) => r.message.content[0])).toMatchObject([
      { type: 'tool_use', name: 'view_file' },
      { type: 'tool_result', content: 'older' },
      { type: 'tool_result', tool_use_id: call.id, content: 'newer' },
    ])
    expect(out[2].message.content[0].tool_use_id).not.toBe(call.id)
  })

  it('gives each parallel call the result at its own step_index, whatever order the lines come in', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', {
        step_index: 10,
        tool_calls: [
          { name: 'run_command', args: {} },
          { name: 'view_file', args: {} },
          { name: 'grep_search', args: {} },
        ],
      }) +
        // A step for the model between the response and its results.
        stepLine('EPHEMERAL_MESSAGE', { step_index: 11, content: 'note for the model' }) +
        // Each line is written when its step finishes: the file view first.
        stepLine('VIEW_FILE', { step_index: 13, content: 'file body' }) +
        stepLine('GREP_SEARCH', { step_index: 14, content: 'matches' }) +
        stepLine('GENERIC', { step_index: 12, content: 'cmd output' }),
    )
    const [run, view, grep] = out[0].message.content
    const results = Object.fromEntries(
      out
        .flatMap((r) => r.message?.content ?? [])
        .filter((b: any) => b.type === 'tool_result')
        .map((b: any) => [b.tool_use_id, b.content]),
    )
    expect(results).toEqual({ [run.id]: 'cmd output', [view.id]: 'file body', [grep.id]: 'matches' })
  })

  it('counts a cleared or invalid step between a response and its results by its kind', () => {
    const results = (out: any[]) =>
      Object.fromEntries(
        out
          .flatMap((r) => r.message?.content ?? [])
          .filter((b: any) => b.type === 'tool_result')
          .map((b: any) => [b.tool_use_id, b.content]),
      )
    const calls = (index: number, n: number) =>
      stepLine('PLANNER_RESPONSE', {
        step_index: index,
        tool_calls: Array.from({ length: n }, (_, k) => ({ name: `tool_${k}`, args: {} })),
      })
    // A context step, not shown: still a step between the response and its results.
    let { rows: out } = project(
      calls(10, 3) +
        stepLine('EPHEMERAL_MESSAGE', { step_index: 11, status: 'CLEARED', content: 'gone' }) +
        stepLine('GENERIC', { step_index: 12, content: 'a' }) +
        stepLine('VIEW_FILE', { step_index: 13, content: 'b' }) +
        stepLine('GREP_SEARCH', { step_index: 14, content: 'c' }),
    )
    let [a, b, c] = out[0].message.content
    expect(results(out)).toEqual({ [a.id]: 'a', [b.id]: 'b', [c.id]: 'c' })
    expect(JSON.stringify(out)).not.toContain('gone')
    fs.rmSync(path.join(root, 'projected.jsonl'), { force: true })
    fs.rmSync(path.join(root, 'projected.jsonl.cursor'), { force: true })
    // A tool step, not shown: its call is answered with nothing, the next gets the next result.
    ;({ rows: out } = project(
      calls(20, 2) +
        stepLine('VIEW_FILE', { step_index: 21, status: 'INVALID', content: 'gone' }) +
        stepLine('GENERIC', { step_index: 22, content: 'b' }),
    ))
    ;[a, b] = out[0].message.content
    expect(results(out)).toEqual({ [a.id]: 'No result recorded', [b.id]: 'b' })
    expect(JSON.stringify(out)).not.toContain('gone')
  })

  it('names the Bridge tool of both MCP call forms of agy 1.5.20 and nothing else', () => {
    const lazy = (ServerName: string) => ({
      name: 'call_mcp_tool',
      args: { ServerName, ToolName: 'Read', Arguments: { path: 'a' } },
    })
    expect(bridgeToolName(lazy('bridge'), 'bridge')).toBe('Read')
    // In the transcript each argument value is JSON-encoded.
    expect(
      bridgeToolName({ name: 'call_mcp_tool', args: { ServerName: '"bridge"', ToolName: '"Read"' } }, 'bridge'),
    ).toBe('Read')
    expect(bridgeToolName(lazy('other'), 'bridge')).toBeUndefined()
    expect(bridgeToolName({ name: 'mcp_bridge_Read' }, 'bridge')).toBe('Read')
    for (const name of ['mcp__bridge__Read', 'mcp_bridge_', 'mcp_other_Read', 'run_command'])
      expect(bridgeToolName({ name }, 'bridge'), name).toBeUndefined()
  })

  it.each(['legacy', 'preview', 'full'] as const)(
    'binds the cursor to the full native source after %s projection',
    (source) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      const complete = Array.from({ length: 120 }, (_, i) => `MARK_${i.toString().padStart(3, '0')} `).join('')
      fs.writeFileSync(
        preview,
        stepLine('PLANNER_RESPONSE', {
          step_index: 1,
          content: 'MARK_000 <truncated 3810 bytes>',
          truncated_fields: ['content'],
        }),
      )
      fs.writeFileSync(full, stepLine('PLANNER_RESPONSE', { step_index: 1, content: complete }))
      new AntigravityTranscript(source === 'full' ? full : preview, output, 'native', () => {}).drain()
      if (source === 'legacy') {
        const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
        delete cursor.source
        fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      }
      new AntigravityTranscript(full, output, 'native', () => {}).drain()
      new AntigravityTranscript(full, output, 'native', () => {}).drain()
      expect(chat(output).map((row) => row.message.content[0].text)).toEqual([complete])
    },
  )

  it.each(['none', 'before replacement', 'after replacement', 'before checkpoint'] as const)(
    'preserves main-format cursor observations when migrating full history (%s interruption)',
    (interruption) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      fs.writeFileSync(preview, stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'preview '.repeat(600) }))
      fs.writeFileSync(full, stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'complete native answer' }))
      const old = new AntigravityTranscript(preview, output, 'native', () => {})
      old.cost(1.25, false)
      old.cost(2.5, true)
      old.context(12345)
      old.title('Keep this title')
      old.thinkingDisplay(false)
      const observations = rows(output).filter((entry) => entry.type !== 'assistant')
      const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      delete cursor.source // The format written by main before source tracking.
      fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      if (interruption !== 'none') {
        const rename = fs.renameSync
        const fault = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
          if (to === output && interruption === 'before replacement') throw new Error('interrupted migration')
          if (to === `${output}.cursor` && interruption === 'before checkpoint')
            throw new Error('interrupted migration')
          rename(from, to)
          if (to === output && interruption === 'after replacement') throw new Error('interrupted migration')
        })
        try {
          expect(() => new AntigravityTranscript(full, output, 'native', () => {})).toThrow('interrupted migration')
        } finally {
          fault.mockRestore()
        }
      }
      new AntigravityTranscript(full, output, 'native', () => {}).drain()
      new AntigravityTranscript(full, output, 'native', () => {}).drain()
      expect(rows(output).filter((entry) => entry.type !== 'assistant')).toEqual(observations)
      expect(
        rows(output)
          .filter((entry) => entry.type === 'assistant')
          .map((entry) => entry.message.content[0].text),
      ).toEqual(['complete native answer'])
      expect(JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))).toMatchObject({
        source: full,
        costUsd: 2.5,
        contextTokens: 12345,
        title: 'Keep this title',
        thinkingExpanded: false,
      })
    },
  )

  it.each([false, true])(
    'keeps foreign chain entries at their native anchor across source migration (indexless=%s)',
    (indexless) => {
      const preview = path.join(root, 'transcript.jsonl')
      const full = path.join(root, 'transcript_full.jsonl')
      const output = path.join(root, 'projected.jsonl')
      const native = (complete: boolean) =>
        [0, 1]
          .map((index) => {
            const row = JSON.parse(
              stepLine('PLANNER_RESPONSE', {
                step_index: index,
                content: `${index}: ${complete ? 'full answer '.repeat(40) : 'preview'}`,
              }),
            )
            if (indexless) delete row.step_index
            return JSON.stringify(row) + '\n'
          })
          .join('')
      fs.writeFileSync(preview, native(false))
      fs.writeFileSync(full, native(true))
      new AntigravityTranscript(preview, output, 'native', () => {}).drain()
      const [first, second] = rows(output)
      const note = { type: 'system', uuid: 'bridge-note', parentUuid: first.uuid, content: 'Bridge explanation' }
      const future = { type: 'future-entry', uuid: 'bridge-future', parentUuid: note.uuid, content: 'Keep me' }
      const existing = [first, note, future, { ...second, parentUuid: future.uuid }]
      fs.writeFileSync(output, existing.map((row) => JSON.stringify(row) + '\n').join(''))
      const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
      cursor.output = fs.statSync(output).size
      delete cursor.source
      fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
      for (let reopen = 0; reopen < 2; reopen++) {
        new AntigravityTranscript(full, output, 'native', () => {}).drain()
        const result = rows(output)
        expect(result.map((row) => row.uuid)).toEqual(existing.map((row) => row.uuid))
        expect(result.slice(1, 3)).toEqual([note, future])
        expect(result[3].parentUuid).toBe(future.uuid)
        expect(result[3].message.content[0].text).toContain('full answer')
      }
    },
  )

  it('continues the full native parent chain including turns made outside Bridge', () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    const q1 = stepLine('USER_INPUT', { step_index: 0, content: 'Q1' })
    fs.writeFileSync(preview, q1)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    fs.writeFileSync(
      full,
      q1 +
        stepLine('USER_INPUT', { step_index: 1, content: 'Q2' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 2, content: 'A2' }),
    )
    const migrated = new AntigravityTranscript(full, output, 'native', () => {})
    fs.appendFileSync(full, stepLine('USER_INPUT', { step_index: 3, content: 'Q3' }))
    migrated.drain()
    const result = chat(output)
    expect(result.map((row) => row.message.content[0].text)).toEqual(['Q1', 'Q2', 'A2', 'Q3'])
    expect(result.map((row) => row.parentUuid)).toEqual([null, ...result.slice(0, -1).map((row) => row.uuid)])
  })

  it('preserves manual compact metadata across full-source migration', () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    const line = stepLine('CHECKPOINT', { step_index: 0, content: '' })
    fs.writeFileSync(preview, line)
    fs.writeFileSync(full, line)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    const original = rows(output)
    expect(original).toHaveLength(1)
    original[0].compactMetadata = { trigger: 'manual', preTokens: 123 }
    fs.writeFileSync(output, original.map((row) => JSON.stringify(row) + '\n').join(''))
    const cursor = JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))
    cursor.output = fs.statSync(output).size
    fs.writeFileSync(`${output}.cursor`, JSON.stringify(cursor))
    new AntigravityTranscript(full, output, 'native', () => {}).drain()
    expect(rows(output)[0].compactMetadata).toEqual(original[0].compactMetadata)
  })

  it.each(['missing', 'empty', 'torn'])('keeps the prior projection when the full source is %s', (state) => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl')
    const output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(preview, stepLine('USER_INPUT', { content: 'Keep history' }))
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    if (state !== 'missing') fs.writeFileSync(full, state === 'empty' ? '' : '{"step":')
    const before = fs.readFileSync(output, 'utf8'),
      cursor = fs.readFileSync(`${output}.cursor`, 'utf8')
    expect(() => new AntigravityTranscript(full, output, 'native', () => {})).toThrow(/Full native transcript/)
    expect(fs.readFileSync(output, 'utf8')).toBe(before)
    expect(fs.readFileSync(`${output}.cursor`, 'utf8')).toBe(cursor)
  })

  it('retains the projection and cursor until a valid full-source prefix catches up', () => {
    const preview = path.join(root, 'transcript.jsonl'),
      full = path.join(root, 'transcript_full.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const first = stepLine('USER_INPUT', { step_index: 0, content: 'first' }),
      second = stepLine('USER_INPUT', { step_index: 1, content: 'second' })
    fs.writeFileSync(preview, first + second)
    new AntigravityTranscript(preview, output, 'native', () => {}).drain()
    const before = fs.readFileSync(output, 'utf8'),
      cursor = fs.readFileSync(`${output}.cursor`, 'utf8')
    fs.writeFileSync(full, first)
    expect(() => new AntigravityTranscript(full, output, 'native', () => {})).toThrow(/Full native transcript/)
    expect(fs.readFileSync(output, 'utf8')).toBe(before)
    expect(fs.readFileSync(`${output}.cursor`, 'utf8')).toBe(cursor)
    fs.appendFileSync(full, second)
    new AntigravityTranscript(full, output, 'native', () => {}).drain()
    expect(chat(output).map((row) => row.message.content[0].text)).toEqual(['first', 'second'])
  })

  it('projects a repeated step line once', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const user = stepLine('USER_INPUT', { content: 'once' })
    fs.writeFileSync(input, user + user)
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.drain()
    fs.appendFileSync(input, user)
    new AntigravityTranscript(input, output, 'native', () => {}).drain()
    expect(rows(output)).toHaveLength(1)
  })

  it('reads a rewritten transcript again and projects only the steps after the rewind point', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const first = stepLine('USER_INPUT', { step_index: 0, content: 'first' })
    fs.writeFileSync(
      input,
      first +
        stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'old answer' }) +
        stepLine('USER_INPUT', { step_index: 2, content: 'dropped' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'dropped answer, a long one' }),
    )
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    mapper.drain()
    // /rewind to the first answer: agy rewrites the file shorter, then continues.
    fs.writeFileSync(input, first + stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'old answer' }))
    mapper.drain()
    fs.appendFileSync(input, stepLine('USER_INPUT', { step_index: 2, content: 'again' }))
    mapper.drain()
    expect(diagnostic).toHaveBeenCalledWith('native transcript rewritten')
    expect(chat(output).map((r) => r.message.content[0].text)).toEqual([
      'first',
      'old answer',
      'dropped',
      'dropped answer, a long one',
      'again',
    ])
  })

  it("follows agy's /rewind: a message appended at an earlier step_index forks from that message's parent", () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(
      input,
      stepLine('USER_INPUT', { step_index: 0, content: 'first' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 1, content: 'first answer' }) +
        stepLine('USER_INPUT', { step_index: 2, content: 'second' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'second answer' }),
    )
    const diagnostic = vi.fn()
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    // A restart in between: the parents are read back from the step record.
    // As agy 1.5.20 live: the file is kept; the new message takes index 2.
    fs.appendFileSync(
      input,
      stepLine('USER_INPUT', { step_index: 2, content: 'again', created_at: '2026-12-02T00:00:00Z' }) +
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'again answer' }),
    )
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('native conversation rewound')
    const out = chat(output)
    const byText = (text: string) => out.find((r) => r.message.content[0].text === text)
    expect(out.map((r) => r.message.content[0].text)).toEqual([
      'first',
      'first answer',
      'second',
      'second answer',
      'again',
      'again answer',
    ])
    expect(byText('again').parentUuid).toBe(byText('second').parentUuid)
    expect(byText('again answer').parentUuid).toBe(byText('again').uuid)
    expect(new Set(out.map((r) => r.uuid)).size).toBe(out.length)
  })

  it('waits for unfinished steps, hides rewound ones and closes calls that never got a result', () => {
    const { rows: out } = project(
      stepLine('PLANNER_RESPONSE', { status: 'GENERATING', content: 'partial' }) +
        stepLine('PLANNER_RESPONSE', { tool_calls: [{ name: 'run_command', args: {} }] }) +
        stepLine('RUN_COMMAND', { status: 'RUNNING' }) +
        stepLine('USER_INPUT', { status: 'CLEARED', content: 'rewound' }) +
        stepLine('USER_INPUT', { content: 'next' }),
    )
    expect(out.map((r) => r.type)).toEqual(['assistant', 'user', 'user'])
    const call = out[0].message.content[0]
    expect(out[1].message.content[0]).toEqual({
      type: 'tool_result',
      tool_use_id: call.id,
      content: 'No result recorded',
    })
    expect(JSON.stringify(out)).not.toContain('partial')
    expect(JSON.stringify(out)).not.toContain('rewound')
  })

  it.each(['missing', 'empty', 'unfinished'])(
    'resumes an empty projection with %s input before its first turn',
    (inputState) => {
      const input = path.join(root, 'transcript.jsonl'),
        output = path.join(root, 'projected.jsonl')
      const line = stepLine('USER_INPUT', { content: 'first after empty resume' })
      if (inputState !== 'missing') fs.writeFileSync(input, inputState === 'empty' ? '' : line.slice(0, -1))
      new AntigravityTranscript(input, output, 'native', () => {}).drain()
      expect(JSON.parse(fs.readFileSync(`${output}.cursor`, 'utf8'))).toMatchObject({
        input: 0,
        output: 0,
        parent: null,
      })
      const resumed = new AntigravityTranscript(input, output, 'native', () => {})
      fs.writeFileSync(input, line)
      resumed.drain()
      resumed.drain()
      expect(rows(output)).toHaveLength(1)
      expect(rows(output)[0].message.content).toEqual([{ type: 'text', text: 'first after empty resume' }])
    },
  )

  it('recovers a legacy empty projection without its cursor', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(output, '')
    fs.writeFileSync(`${output}.steps`, '')
    const resumed = new AntigravityTranscript(input, output, 'native', () => {})
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'legacy resume' }))
    resumed.drain()
    expect(rows(output)).toHaveLength(1)
  })

  it.each(['projection', 'steps', 'cursor'])('preserves a damaged %s rather than resetting its history', (damaged) => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const file = damaged === 'projection' ? output : `${output}.${damaged}`
    fs.writeFileSync(output, '')
    fs.writeFileSync(file, 'damaged history')
    expect(() => new AntigravityTranscript(input, output, 'native', () => {})).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe('damaged history')
  })

  it.each(['native DB', 'journal'] as const)(
    'streams growing %s snapshots once and stores one final answer',
    (source) => {
      const input = path.join(root, 'stream.jsonl'),
        output = path.join(root, 'projected.jsonl')
      const mapper = new AntigravityTranscript(input, output, 'native', vi.fn())
      const streaming = vi.fn()
      mapper.streaming = streaming
      mapper.thinking = () => ({ thinkingDurationMs: 6399.529872, thinkingExpanded: false })
      for (const content of ['Hello', 'Hello', 'Hello world']) {
        if (source === 'native DB') mapper.preview({ step_index: 3, content, thinking: 'Native thought' })
        else {
          fs.appendFileSync(
            input,
            stepLine('PLANNER_RESPONSE', { step_index: 3, status: 'GENERATING', content, thinking: 'Native thought' }),
          )
          mapper.drain()
        }
      }
      expect(streaming).toHaveBeenCalledTimes(2)
      expect(rows(output)).toEqual([])
      fs.appendFileSync(
        input,
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'Hello world', thinking: 'Native thought' }),
      )
      mapper.drain()
      const final = rows(output).filter((entry) => entry.type === 'assistant')
      expect(final).toHaveLength(1)
      expect(streaming.mock.calls.map(([entry]) => entry.message.id)).toEqual([
        final[0].message.id,
        final[0].message.id,
      ])
      expect(streaming.mock.calls[0]![0].uuid).not.toBe(final[0].uuid)
      expect(final[0]).toMatchObject({ thinkingDurationMs: 6399.529872, thinkingExpanded: false })
      fs.appendFileSync(input, stepLine('PLANNER_RESPONSE', { step_index: 3, status: 'GENERATING', content: 'stale' }))
      mapper.drain()
      expect(streaming).toHaveBeenCalledTimes(2)
      mapper.preview({ step_index: 3, content: 'stale DB snapshot', thinking: '' })
      expect(streaming).toHaveBeenCalledTimes(2)
      new AntigravityTranscript(input, output, 'native', vi.fn()).drain()
      expect(rows(output)).toHaveLength(1)
    },
  )

  it('keeps split UTF-8, reports broken lines and resumes from the committed offset with pending calls', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    const line = Buffer.from(stepLine('PLANNER_RESPONSE', { content: 'Привет', tool_calls: [{ name: 'x', args: {} }] }))
    fs.writeFileSync(input, line.subarray(0, line.length - 4))
    mapper.drain()
    expect(rows(output)).toEqual([])
    fs.appendFileSync(input, line.subarray(line.length - 4))
    fs.appendFileSync(input, '{"new_google_event":true}\ninvalid\n')
    mapper.drain()
    expect(rows(output)[0].message.content[0]).toEqual({ type: 'text', text: 'Привет' })
    expect(diagnostic).toHaveBeenCalledTimes(2)
    const resumed = new AntigravityTranscript(input, output, 'native', diagnostic)
    resumed.drain()
    expect(resumed.bytesRead).toBe(0)
    fs.appendFileSync(input, stepLine('MCP_TOOL', { content: 'result' }))
    resumed.drain()
    const out = rows(output)
    expect(out).toHaveLength(2)
    expect(out[1].message.content[0]).toMatchObject({ tool_use_id: out[0].message.content[1].id, content: 'result' })
    expect(out[1].parentUuid).toBe(out[0].uuid)
  })

  it('shows a turn error once whether the CLI wrote it as a step or only the Stop hook reported it', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'a' }) + stepLine('ERROR_MESSAGE', { error: 'quota' }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.note('error', 'error', 'quota from hook')
    fs.appendFileSync(input, stepLine('USER_INPUT', { content: 'b' }))
    mapper.note('error', 'error', 'second turn error')
    expect(
      rows(output)
        .filter((r) => r.level === 'error')
        .map((r) => r.content),
    ).toEqual(['quota', 'second turn error'])
  })

  it('shows a turn error and an interruption once when the hook reports them before the step', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'a' }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.note('error', 'error', 'quota from hook')
    fs.appendFileSync(input, stepLine('ERROR_MESSAGE', { error: 'quota' }))
    mapper.drain()
    mapper.turnStarted()
    mapper.note('canceled', 'info', 'Interrupted by user', true)
    fs.appendFileSync(input, stepLine('PLANNER_RESPONSE', { status: 'CANCELED', content: 'partial' }))
    mapper.drain()
    mapper.turnStarted()
    mapper.note('error', 'error', 'next turn error')
    const notes = rows(output).filter((r) => r.type === 'system' && r.subtype !== 'api_usage')
    expect(notes.map((r) => [r.level, r.content, r.interruptedByUser ?? false])).toEqual([
      ['error', 'quota from hook', false],
      ['info', 'Interrupted by user', true],
      ['error', 'next turn error', false],
    ])
  })

  it('measures throughput and memory on 30,000 records without retaining the log', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const count = 30000
    fs.writeFileSync(
      input,
      Array.from({ length: count }, () => stepLine('PLANNER_RESPONSE', { content: 'bounded synthetic message' })).join(
        '',
      ),
    )
    const mapper = new AntigravityTranscript(input, output, 'benchmark', () => {})
    const before = process.memoryUsage().heapUsed
    const start = performance.now()
    // One pass reads at most 4 MiB; the watcher drains again on the next change.
    while (mapper.bytesRead < fs.statSync(input).size) mapper.drain()
    const elapsed = performance.now() - start
    const memory = Math.max(0, process.memoryUsage().heapUsed - before)
    console.info(`Antigravity mapper: ${Math.round(count / (elapsed / 1000))} records/s; heap delta ${memory} bytes`)
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
    expect(memory).toBeLessThan(64 * 1024 * 1024)
    expect(elapsed).toBeLessThan(30000)
    expect(rows(output)).toHaveLength(count)
    mapper.drain()
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
  }, 40000)

  it.each([1100000, 4500000])('keeps a valid %i-byte native answer across bounded drain passes', (size) => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const answer = 'a'.repeat(size)
    fs.writeFileSync(input, stepLine('PLANNER_RESPONSE', { content: answer }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    for (let i = 0; i < 4 && !mapper.caughtUp; i++) mapper.drain()
    expect(chat(output).map((row) => row.message.content[0].text)).toEqual([answer])
  })

  it.each(['missing', 'removed', 'truncated', 'partial'] as const)(
    'does not report an unread %s source as caught up',
    (state) => {
      const input = path.join(root, 'native.jsonl'),
        output = path.join(root, 'projection.jsonl')
      if (state !== 'missing') fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'before' }))
      const mapper = new AntigravityTranscript(input, output, 'native', () => {})
      mapper.drain()
      if (state === 'removed') fs.unlinkSync(input)
      if (state === 'truncated') fs.truncateSync(input)
      if (state === 'partial') {
        fs.appendFileSync(input, '{"step')
        mapper.drain()
      }
      expect(mapper.caughtUp).toBe(false)
    },
  )

  it('skips malformed records and recovers the last checkpoint after a torn output', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const diagnostic = vi.fn()
    fs.writeFileSync(input, 'x'.repeat(1100000) + '\n' + stepLine('USER_INPUT', { content: 'ok' }))
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('invalid JSON')
    const original = fs.readFileSync(output, 'utf8')
    fs.appendFileSync(output, '{crash')
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(fs.readFileSync(output, 'utf8')).toBe(original)
  })
})
interface StartOptions {
  resume?: PtySession
  deferred?: boolean
  dir?: string
  cwd?: string
  /** null: no `--model`, as a resume that restores the chat's pick. */
  model?: string | null
  effort?: string
  /** false: do not wait for the prompt (a CLI stopped before it). */
  prompt?: boolean
  /** More of the chat's launch config (permission mode, extra flags). */
  config?: Partial<EngineLaunch['config']>
}

/** The test server is Bridge on config.port: the real MCP gateway
 *  (mcp-http-handler.ts) and the shared hook route (hooks/routes.ts) that agy
 *  hooks reach through the relay. */
async function bridgeServer() {
  if (servers.length) return
  const { Hono } = await import('hono')
  const { handleMcpRequest } = await import('./mcp-http-handler')
  const { startMcpTaskDelivery } = await import('./mcp-tasks')
  const core = await import('./session-core')
  startMcpTaskDelivery(() => [...core.sessions.values()])
  const app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.route('/', (await import('../hooks/routes')).createHooksRoutes())
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const response = await app.fetch(
      new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(raw ? { body: raw } : {}),
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  h.port = (server.address() as { port: number }).port
}
async function start(options: StartOptions = {}) {
  const { resume, deferred = false } = options
  const { antigravityDriver } = await import('./antigravity-launch')
  const gateway = await import('./session-mcp-call')
  const core = await import('./session-core')
  await bridgeServer()
  const messages: Record<string, any>[] = []
  let session!: PtySession
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => {
      const message = JSON.parse(raw)
      messages.push(message)
      if (message.type === 'mcp:call')
        queueMicrotask(() => {
          if (message.input.file_path === 'denied.txt') gateway.handleMcpDenied(message.requestId, 'Denied on client')
          else
            gateway.handleMcpResponse(message.requestId, { content: [{ type: 'text', text: 'Client file content' }] })
        })
    },
  }
  let output = ''
  const launch: EngineLaunch = {
    ws: ws as never,
    userName: 'fixture',
    tokenId: 'fixture',
    sessionId: `fake-${sessions.length}-${Math.random().toString(36).slice(2)}`,
    settingsDir: resume?.settingsDir ?? options.dir ?? path.join(root, 'session'),
    settingsDirSource: resume ? 'reuse' : 'fresh',
    ownsSettingsDir: !resume,
    config: {
      engine: 'antigravity',
      ...(options.model === null ? {} : { model: options.model ?? 'fake-google-model' }),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      resumeConversationId: resume?.cliConversationId ?? undefined,
      deferTranscript: deferred,
      ...options.config,
      carryRegistrations: {
        // Внешний инструмент клиента; Read — встроенный инструмент шлюза.
        registeredTools: [{ name: 'ClientLookup', description: 'Client lookup', inputSchema: { type: 'object' } }],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
      },
    },
    requestedResumeId: resume?.cliConversationId ?? undefined,
    resumeNotFound: false,
    manifest: null,
    host: {
      register: (s) => {
        session = s
        s.engine = 'antigravity'
        core.sessions.set(s.id, s)
      },
      // The core's own finalizer: the exited session leaves the registry (the
      // gateway looks a live one up by endpoint) and SessionEnd settles with
      // session:closed, as the production host wires it (session-core.ts).
      finalizeExit: (id, exitCode) => core.finalizeSessionTeardown(id, 'pty-exit', exitCode),
      recordCompactLink: () => {},
      followCompactLinks: (id) => id,
      cleanupSessionDir: () => {},
    },
  }
  session = await antigravityDriver.launch(launch)
  sessions.push(session)
  session.pty.onData((data) => {
    output += data
  })
  if (options.prompt !== false) {
    await expect.poll(() => output, { timeout: 15000 }).toContain('agy>')
    // Bridge's own /mcp at agy's first prompt (loadBridgeTools) ends before a test types into agy.
    const { getSessionInputSnapshot } = await import('./session-input-coordinator')
    await expect
      .poll(() => session.mcpInitialized === true && getSessionInputSnapshot(session).activeKind === null, {
        timeout: 15000,
      })
      .toBe(true)
  }
  return { session, messages, output: () => output, projection: () => h.watches.at(-1)! }
}

const exited = (session: PtySession) => new Promise<void>((resolve) => session.pty.onExit(() => resolve()))

/** The shared account signed in: agy's token file in the shared home (invented content). */
const signIn = () => {
  const file = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'fake-token')
}

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 0 }, () => {
  it('reads an image offloaded by the native session without granting project file access', async () => {
    const cli = await start()
    const id = cli.session.cliConversationId!
    const settings = JSON.parse(
      fs.readFileSync(path.join(cli.session.settingsDir, '.bridge-agy-settings.json'), 'utf8'),
    )
    expect(settings.permissions.deny).not.toContain('read_file(*)')
    const brain = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'brain')
    const media = path.join(brain, id, '.system_generated', 'steps', '3', 'media_0.png')
    fs.mkdirSync(path.dirname(media), { recursive: true })
    fs.writeFileSync(media, Buffer.from('89504e470d0a1a0a00000000', 'hex'))
    const read = (file: string, name = 'read_file') =>
      cli.session.nativeHooks?.('PreToolUse', {
        conversationId: id,
        toolCall: { id: 'offloaded-image', name, args: { Path: file } },
      })
    expect(await read(media)).toMatchObject({ decision: 'auto_approve' })
    const project = path.join(root, 'project-image.png')
    fs.copyFileSync(media, project)
    expect(await read(project)).toMatchObject({ decision: 'deny' })
    const linked = path.join(path.dirname(media), 'media_1.png')
    fs.symlinkSync(project, linked)
    expect(await read(linked)).toMatchObject({ decision: 'deny' })
    const text = path.join(path.dirname(media), 'media_2.png')
    fs.writeFileSync(text, 'a project file is not an image')
    expect(await read(text)).toMatchObject({ decision: 'deny' })
    expect(await read(media, 'write_file')).toMatchObject({ decision: 'deny' })
    const other = path.join(brain, 'other-conversation', '.system_generated', 'steps', '3', 'media_0.png')
    fs.mkdirSync(path.dirname(other), { recursive: true })
    fs.copyFileSync(media, other)
    expect(await read(other)).toMatchObject({ decision: 'deny' })
    expect(await read(path.dirname(media))).toMatchObject({ decision: 'deny' })
  }, 60000)

  it("gives each chat its own current tool schemas from agy's shared folder and leaves none behind", async () => {
    // agy writes the on-demand schemas of every chat of this server into one
    // folder named after the gateway (<appDir>/mcp/bridge, seen on the stand:
    // one write per connect, Read.json = {name, description, parameters}).
    const folder = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'mcp', 'bridge')
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'Gone.json'), '{"name":"Gone"}') // left by an earlier server
    const cli = await start()
    expect(fs.existsSync(path.join(folder, 'Gone.json'))).toBe(false)
    const { sessionToolCatalog } = await import('./mcp-session-catalog')
    const own = sessionToolCatalog(cli.session).tools.find((tool) => tool.name === 'ClientLookup')!
    // Another chat's agy wrote its own variant and a tool this chat does not have.
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'ClientLookup.json'), '{"name":"ClientLookup","description":"another chat"}')
    fs.writeFileSync(path.join(folder, 'OtherLookup.json'), '{"name":"OtherLookup"}')
    fs.writeFileSync(path.join(folder, 'instructions.md'), "user-tools run on another chat's machine")
    const id = cli.session.cliConversationId!
    const hook = (event: string, file: string) =>
      cli.session.nativeHooks?.(event, {
        conversationId: id,
        toolCall: { id: `schema-${file}`, name: 'read_file', args: { Path: path.join(folder, file) } },
      })
    expect(await hook('PreToolUse', 'OtherLookup.json')).toMatchObject({ decision: 'deny' })
    expect(await hook('PreToolUse', 'ClientLookup.json')).toMatchObject({ decision: 'auto_approve' })
    expect(await hook('PreToolUse', 'instructions.md')).toMatchObject({ decision: 'auto_approve' })
    expect(await hook('PostToolUse', 'ClientLookup.json')).toEqual({
      overwriteResult: JSON.stringify({ name: own.name, description: own.description, parameters: own.inputSchema }),
    })
    expect(await hook('PostToolUse', 'instructions.md')).toEqual({ overwriteResult: cli.session.gatewayInstructions })
    expect(cli.session.gatewayInstructions).toContain('user-tools')
    const core = await import('./session-core')
    const exit = exited(cli.session)
    core.destroySession(cli.session.id, 'explicit_end')
    await exit
    await expect.poll(() => fs.existsSync(folder), { timeout: 10000 }).toBe(false)
  }, 60000)

  it('runs text and client tools, denies native tools, finishes only on Stop and resumes without duplicates', async () => {
    const cli = await start()
    // The shared home is prepared once: hooks, statuses, a resume and another
    // launch never rewrite the files that running agy processes read.
    const home = path.join(root, 'antigravity-home')
    // agy's own conversation data (brain/, conversations/<id>.db) changes with every turn.
    const own = (file: string) =>
      [`${path.sep}brain${path.sep}`, `${path.sep}conversations${path.sep}`].some((dir) => file.includes(dir))
    const shared = () =>
      Object.fromEntries(
        files(home)
          .filter((file) => !own(file) && !file.endsWith('.lock'))
          .map((file) => [file, fs.statSync(file).mtimeMs]),
      )
    const before = shared()
    // Five relays and hooks.json; agy's settings.json is not Bridge's.
    expect(Object.keys(before).length).toBeGreaterThanOrEqual(6)
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).length, { timeout: 15000 })
      .toBe(2)
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    const dir = cli.session.settingsDir
    cli.session.pty.write('wait for Stop\r')
    await expect.poll(() => fs.existsSync(path.join(dir, 'fake-stop.pending')), { timeout: 15000 }).toBe(true)
    expect(sessionCliControl(cli.session)?.liveWork()).not.toBeNull()
    fs.writeFileSync(path.join(dir, 'fake-stop.release'), '')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    // Встроенный Read и внешний ClientLookup идут через настоящий шлюз к клиенту.
    for (const command of ['tool allow', 'tool deny', 'tool client', 'native']) {
      cli.session.pty.write(command + '\r')
      await expect
        .poll(() => chat(cli.projection()).at(-1)?.message.content?.[0]?.text, { timeout: 15000 })
        .toBe(`Fake response: ${command}`)
      await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    }
    expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual([
      'Read',
      'Read',
      'ClientLookup',
    ])
    const saved = chat(cli.projection())
    expect(JSON.stringify(saved)).toContain('Client file content')
    expect(JSON.stringify(saved)).toContain('Denied on client')
    expect(JSON.stringify(saved)).toContain('Native tool denied')
    // The client's built-in tools are marked eager in mcp_config.json and
    // external tools run via call_mcp_tool; projectStep normalizes both to
    // canonical `mcp__bridge__<tool>`, while a denied native tool keeps its name.
    const calls = saved.flatMap((r) => r.message?.content ?? []).filter((b: any) => b.type === 'tool_use')
    expect(calls.map((b: any) => b.name)).toEqual([
      'mcp__bridge__Read',
      'mcp__bridge__Read',
      'mcp__bridge__ClientLookup',
      'run_command',
    ])
    const exit = exited(cli.session)
    cli.session.pty.write('/exit\r')
    await exit
    const resumed = await start({ resume: cli.session })
    expect(chat(resumed.projection())).toEqual(saved)
    resumed.session.pty.write('after resume\r')
    await expect.poll(() => chat(resumed.projection()).length, { timeout: 15000 }).toBe(saved.length + 2)
    expect(chat(resumed.projection()).slice(0, saved.length)).toEqual(saved)
    resumed.session.pty.write('tool deny\r')
    await expect.poll(() => resumed.messages.filter((m) => m.type === 'mcp:call').length, { timeout: 15000 }).toBe(1)
    await expect.poll(() => sessionCliControl(resumed.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    expect(JSON.stringify(chat(resumed.projection()).slice(saved.length + 2))).toContain('Denied on client')
    expect(shared()).toEqual(before)
    // Completed turns are the observed proof of the shared sign-in.
    expect((await import('./antigravity-home')).antigravityAccount().loggedIn).toBe(true)
  }, 60000)

  it.each([false, true])(
    'gives the first message of a new and resumed agy Bridge tools, missing startup status=%s',
    async (missingStatus) => {
      if (missingStatus) vi.stubEnv('FAKE_AGY_NO_INITIAL_STATUS', '1')
      // agy loads its MCP servers for /mcp or while a turn is prepared, and that
      // turn does not wait for them (fake-antigravity.mjs, as agy 1.5.20 live).
      const { submitTextToSession } = await import('./session-io')
      const first = async (resume?: PtySession) => {
        const cli = await start({ resume, prompt: false })
        // Sent at once, before agy's prompt: Bridge holds it until /mcp loaded the gateway.
        submitTextToSession(cli.session, 'tool allow')
        // A resumed chat already ends with the same answer: its turn ends with Stop.
        await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end tool allow')
        expect(chat(cli.projection()).at(-1)?.message.content?.[0]?.text).toBe('Fake response: tool allow')
        expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
        expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-mcp-panel.txt'), 'utf8')).toBe(
          resume ? 'opened\nopened\n' : 'opened\n',
        )
        return cli
      }
      const cli = await first()
      const exit = exited(cli.session)
      cli.session.pty.write('/exit\r')
      await exit
      const resumed = await first(cli.session)
      expect(JSON.stringify(chat(resumed.projection()))).not.toContain('No Bridge MCP tools')
      expect(cli.messages.concat(resumed.messages).filter((m) => m.type === 'session:error')).toEqual([])
    },
    60000,
  )

  describe('when loading Bridge tools at the first prompt fails', () => {
    const writes = (session: PtySession) => {
      const seen: string[] = []
      const write = session.pty.write.bind(session.pty)
      session.pty.write = (data: string) => {
        seen.push(data)
        write(data)
      }
      return seen
    }
    const withLimit = async (ms: number, body: () => Promise<void>) => {
      const launch = await import('./antigravity-launch')
      launch.setAntigravityMcpLoadLimitForTests(ms)
      try {
        await body()
      } finally {
        launch.setAntigravityMcpLoadLimitForTests(undefined)
      }
    }
    for (const [mode, what] of [
      ['silent', 'no tools/list'],
      ['norow', 'no loaded server row'],
    ] as const) {
      it(`returns the first message unsent when /mcp gives ${what} and the panel closes`, async () => {
        vi.stubEnv('FAKE_AGY_MCP_PANEL', mode)
        await withLimit(600, async () => {
          const { submitTextToSession } = await import('./session-io')
          const cli = await start({ prompt: false })
          const seen = writes(cli.session)
          const exit = exited(cli.session)
          submitTextToSession(cli.session, 'first text')
          await exit
          expect(seen.join('')).not.toContain('first text')
          expect(cli.output()).not.toContain('turn-end')
          expect(cli.messages).toContainEqual(
            expect.objectContaining({ type: 'session:output', data: expect.stringContaining('first text') }),
          )
          expect(cli.messages).toContainEqual(
            expect.objectContaining({ type: 'session:error', error: expect.stringContaining('tools were not loaded') }),
          )
          expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
            expect.objectContaining({ reason: 'bridge tools not loaded before the first message', listed: 'false' }),
          )
        })
      }, 40000)
    }

    it('does not type the first message into a /mcp panel that did not close, and says so', async () => {
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'stuck')
      await withLimit(600, async () => {
        const { submitTextToSession } = await import('./session-io')
        const launch = await import('./antigravity-launch')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        const exit = exited(cli.session)
        submitTextToSession(cli.session, 'first text')
        await exit
        expect(cli.messages).toContainEqual(
          expect.objectContaining({ type: 'session:error', error: launch.ANTIGRAVITY_PANEL_STUCK }),
        )
        // Three Esc, then nothing: the message never reached the panel.
        expect(seen.filter((data) => data === '\x1b')).toHaveLength(3)
        expect(seen.join('')).not.toContain('first text')
        expect(cli.output()).not.toContain('turn-end')
        // The text is handed back to the chat, not lost.
        expect(cli.messages).toContainEqual(
          expect.objectContaining({ type: 'session:output', data: expect.stringContaining('first text') }),
        )
        expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
          expect.objectContaining({ reason: 'agy panel did not close; first message not sent', listed: 'true' }),
        )
      })
    }, 40000)

    it('closes the /mcp panel on a Ctrl+C during the preparation, and the next message reaches a turn with the tools', async () => {
      // The first /mcp gets no tools/list within the limit, so the preparation
      // is still waiting with the panel open when Ctrl+C comes; a later /mcp loads.
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'silent-once')
      await withLimit(10_000, async () => {
        const { submitTextToSession, writeInputToSession } = await import('./session-io')
        const { getSessionInputSnapshot } = await import('./session-input-coordinator')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        await expect.poll(() => seen.some((data) => data.endsWith('/mcp\r')), { timeout: 15000 }).toBe(true)
        const cancelledAt = Date.now()
        writeInputToSession(cli.session, '\x03')
        // The key stays out of the panel; Bridge closes the panel it opened.
        await expect.poll(() => seen.at(-1), { timeout: 2000 }).toBe('\x1b')
        expect(seen).not.toContain('\x03')
        await expect
          .poll(() => getSessionInputSnapshot(cli.session).activeKind, { timeout: 3000 })
          .not.toBe('preparation')
        expect(Date.now() - cancelledAt).toBeLessThan(5000)
        submitTextToSession(cli.session, 'tool allow')
        // The message reaches a turn, with Bridge's tools: /mcp ran once more before it.
        await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end tool allow')
        expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
        expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-mcp-panel.txt'), 'utf8')).toBe(
          'opened\nopened\n',
        )
        expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
      })
    }, 40000)

    it('stops waiting and writing when the chat ends during the preparation', async () => {
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'silent')
      await withLimit(2000, async () => {
        const { clearSessionInputState } = await import('./session-input-coordinator')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        const opened = () => seen.findIndex((data) => data.endsWith('/mcp\r'))
        await expect.poll(opened, { timeout: 15000 }).toBeGreaterThanOrEqual(0)
        // The chat's teardown (session-core) while agy still runs: a write would
        // still reach agy here, and the gateway's limit passes meanwhile.
        clearSessionInputState(cli.session)
        await new Promise((resolve) => setTimeout(resolve, 3000))
        expect(seen.slice(opened() + 1)).toEqual([])
        expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
        const exit = exited(cli.session)
        cli.session.pty.kill()
        await exit
      })
    }, 40000)
  })

  it('refuses as signed out an agy that reports "Sign in required" without a token in the shared home', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-launch')
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    vi.stubEnv('FAKE_AGY_SIGNING_IN_BLOCKED', '1')
    launch.setAntigravitySignInGraceForTests(60_000)
    try {
      const cli = await start({ prompt: false })
      await exited(cli.session)
      expect(cli.messages).toContainEqual(
        expect.objectContaining({ type: 'session:error', error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }),
      )
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ reason: 'sign-in refusal', trigger: 'token' }),
      )
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('does not take agy\'s "Sign in required" report while it loads a valid token for a question', async () => {
    signIn()
    vi.stubEnv('FAKE_AGY_SIGNING_IN_BLOCKED', '1')
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
  }, 60000)

  it('writes the cumulative cost agy reports and derives each increase once', async () => {
    vi.stubEnv('FAKE_AGY_COST', '1')
    const cli = await start()
    for (const text of ['first text', 'second text']) {
      cli.session.pty.write(`${text}\r`)
      await expect
        .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
          timeout: 15000,
        })
        .toBe(`Fake response: ${text}`)
    }
    const costs = () => rows(cli.projection()).filter((row) => row.subtype === 'engine_cost')
    // Keep the native running total; readers derive increments per conversation.
    await expect.poll(() => costs().map((row) => row.costUsd), { timeout: 15000 }).toEqual([0.0125, 0.025])
    expect(costs().every((row) => row.costMode === 'cumulative')).toBe(true)
    const { accumulateJsonlStats, resetJsonlStats } = await import('./session-jsonl-stats')
    resetJsonlStats(cli.session)
    for (const row of rows(cli.projection())) accumulateJsonlStats(cli.session, row)
    expect(cli.session.engineCosts).toEqual({ antigravity: { usd: 0.025, estimated: true } })
    expect(costs().every((row) => row.engine === 'antigravity' && row.estimated === true)).toBe(true)
    // Bookkeeping: no conversation line hangs on it.
    const parents = new Set(rows(cli.projection()).map((row) => row.parentUuid))
    expect(costs().some((row) => parents.has(row.uuid))).toBe(false)
    expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
      expect.objectContaining({
        reason: 'status line cost',
        cost: 'total_usd:positive,subagent_usd:zero,estimated:boolean',
      }),
    )
  }, 60000)

  it("writes agy's own count of its context after the turn's usage, for the chat's meter", async () => {
    // Live agy 1.5.20: its status line counted 30681 (its /context) where the
    // model's usage said 22477, and the meter showed 22.5K.
    vi.stubEnv('FAKE_AGY_CONTEXT', '1')
    const cli = await start()
    for (const text of ['first text', 'second text']) {
      cli.session.pty.write(`${text}\r`)
      await expect
        .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
          timeout: 15000,
        })
        .toBe(`Fake response: ${text}`)
    }
    const counted = () => rows(cli.projection()).filter((row) => row.subtype === 'engine_context')
    await expect.poll(() => counted().map((row) => row.contextTokens), { timeout: 15000 }).toEqual([30100, 30200])
    expect(counted().every((row) => row.engine === 'antigravity')).toBe(true)
    const all = rows(cli.projection())
    // Each count follows its turn's usage line, and nothing hangs on it.
    const usage = all.map((row, i) => (row.subtype === 'api_usage' ? i : -1)).filter((i) => i >= 0)
    const context = all.map((row, i) => (row.subtype === 'engine_context' ? i : -1)).filter((i) => i >= 0)
    expect(context[0]).toBeGreaterThan(usage[0]!)
    expect(context[1]).toBeGreaterThan(usage[1]!)
    const parents = new Set(all.map((row) => row.parentUuid))
    expect(counted().some((row) => parents.has(row.uuid))).toBe(false)
    const { engineContextOf } = await import('../../shared/engine-accounting')
    expect(counted().map((row) => engineContextOf(row))).toEqual([30100, 30200])
    const { accumulateJsonlStats, resetJsonlStats } = await import('./session-jsonl-stats')
    resetJsonlStats(cli.session)
    for (const row of all) accumulateJsonlStats(cli.session, row)
    expect(cli.session.contextTokens).toBe(30200)
  }, 60000)

  it("follows the new conversation agy's /clear starts instead of refusing its hooks", async () => {
    const cli = await start()
    const followed: string[] = []
    cli.session.jsonlWatcher = {
      stop() {},
      getFilePath: () => null,
      followFixedTranscript(file: string) {
        followed.push(file)
        h.watches.push(file)
        return true
      },
    }
    const answer = () => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text
    cli.session.pty.write('first text\r')
    await expect.poll(answer, { timeout: 15000 }).toBe('Fake response: first text')
    const first = cli.session.cliConversationId
    // The chat queued /clear and delivered it to the terminal (session-io.ts).
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'queued-clear', '/clear', Date.now())
    cli.session.pty.write('/clear\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 15000 }).not.toBe(first)
    // Its receipt: the queue item is done once agy runs the new conversation.
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:submission', id: 'queued-clear', committed: true }),
    )
    expect(followed).toHaveLength(1)
    expect(path.basename(followed[0]!, '.jsonl')).toBe(cli.session.cliConversationId)
    // The new conversation runs in the chat: its turn lands in its own projection.
    cli.session.pty.write('second text\r')
    await expect.poll(answer, { timeout: 15000 }).toBe('Fake response: second text')
    expect(JSON.stringify(rows(cli.projection()))).not.toContain('first text')
    expect(cli.session.state).toBe('running')
    expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
    const diagnostic = rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))
    expect(diagnostic.filter((row) => row.reason === 'invalid hook or status payload')).toEqual([])
    expect(diagnostic).toContainEqual(expect.objectContaining({ reason: 'native conversation changed' }))
  }, 60000)

  it('keeps a turn ended by a quota error ended when a late status line still says working', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    const conversationId = cli.session.cliConversationId
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
    await cli.session.nativeHooks?.('Stop', {
      conversationId,
      terminationReason: 'ERROR',
      error: 'HTTP 429 RESOURCE_EXHAUSTED',
    })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
    // agy's status line is written after the hook: its last frame of the failed turn.
    await cli.session.nativeHooks?.('Status', { conversationId, agent_state: 'working' })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
    // Inside the next turn the status line is authoritative again.
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    await cli.session.nativeHooks?.('Status', { conversationId, agent_state: 'tool_use' })
    expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
    await cli.session.nativeHooks?.('Stop', { conversationId, fullyIdle: true })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
  }, 60000)

  it('notes a quota error in the chat with its sentence once', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    const conversationId = cli.session.cliConversationId
    const quota =
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 58h29m20s.'
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    await cli.session.nativeHooks?.('Stop', {
      conversationId,
      terminationReason: 'ERROR',
      error: `generating and executing: transport error (ResourceExhausted, HTTP 429): ${quota}: RESOURCE_EXHAUSTED (code 429): ${quota}`,
    })
    await expect
      .poll(() => rows(cli.projection()).find((row) => row.type === 'system' && row.level === 'error')?.content, {
        timeout: 15000,
      })
      .toBe(`generating and executing: transport error (ResourceExhausted, HTTP 429): ${quota}`)
  }, 60000)

  it('does not authorize a conversation change when writing Enter to the PTY fails', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    const first = cli.session.cliConversationId
    cli.session.pty.write('/clear')
    h.failEnter = true
    expect(() => cli.session.pty.write('\r')).toThrow('injected Enter failure')
    const unauthorized = '00000000-0000-4000-8000-000000000001'
    await cli.session.nativeHooks?.('Status', { conversationId: unauthorized, agent_state: 'idle' })
    expect(cli.session.cliConversationId).toBe(first)
    h.failEnter = false
    cli.session.pty.write('\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 15000 }).not.toBe(first)
    expect(cli.session.cliConversationId).not.toBe(unauthorized)
  }, 60000)

  it('retries a failed conversation pointer write and closes tools until publication succeeds', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    const first = cli.session.cliConversationId
    // Deliver only the parser's clear: the hook is controlled deterministically.
    cli.session.pty.write('/clear\r')
    const write = fs.writeFileSync
    const failure = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file).includes('.bridge-agy-transcript-') && !String(file).includes(String(first)))
        throw new Error('injected pointer failure')
      return write(file, ...args)
    })
    const next = { conversationId: '00000000-0000-4000-8000-000000000002', agent_state: 'idle' }
    await cli.session.nativeHooks?.('Status', next)
    expect(cli.session.cliConversationId).toBe(first)
    const tool = { ...next, toolCall: { id: 'blocked', name: 'mcp_bridge_Read', args: {} } }
    expect(await cli.session.nativeHooks?.('PreToolUse', tool)).toMatchObject({ decision: 'deny' })
    expect(await cli.session.nativeHooks?.('PostToolUse', tool)).toHaveProperty('overwriteResult')
    failure.mockRestore()
    await cli.session.nativeHooks?.('Status', next)
    expect(cli.session.cliConversationId).toBe(next.conversationId)
    expect(await cli.session.nativeHooks?.('PreToolUse', tool)).toMatchObject({ decision: 'auto_approve' })
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(cli.session.settingsDir, `.bridge-agy-transcript-${next.conversationId}.json`),
          'utf8',
        ),
      ),
    ).toHaveProperty('path')
  }, 60000)

  it('follows the conversation agy names whatever transcript path its hooks report', async () => {
    // On the acceptance server (agy 1.5.21) Bridge refused every hook and status
    // payload: no working state, no transcript, Bridge tools denied.
    vi.stubEnv('FAKE_AGY_REPORTED_TRANSCRIPT', 'chunk')
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('wait for Stop\r')
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-stop.pending')), { timeout: 15000 })
      .toBe(true)
    expect(sessionCliControl(cli.session)?.liveWork()).not.toBeNull()
    fs.writeFileSync(path.join(cli.session.settingsDir, 'fake-stop.release'), '')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    cli.session.pty.write('tool allow\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: tool allow')
    expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
    expect(JSON.stringify(chat(cli.projection()))).toContain('Client file content')
    const diagnostic = path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl')
    expect(fs.existsSync(diagnostic) ? fs.readFileSync(diagnostic, 'utf8') : '').not.toContain('invalid hook')
  }, 60000)

  it('never hands a chat the sign-in link: it tells the user to ask an administrator and stops the CLI', async () => {
    const home = await import('./antigravity-home')
    const cli = await start({ deferred: true })
    expect(h.watches).toHaveLength(0)
    cli.session.attachTranscript?.()
    expect(h.watches).toHaveLength(1)
    cli.session.pty.write('/child\r')
    const pidFile = path.join(cli.session.settingsDir, 'fake-child.pid')
    await expect.poll(() => fs.existsSync(pidFile)).toBe(true)
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    expect(cli.session.nativeHooks).toBeTypeOf('function')
    const exit = exited(cli.session)
    cli.session.pty.write('/auth\r')
    await exit
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:error', error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }),
    )
    // No message carries the link (or any Google sign-in URL) to the chat.
    expect(JSON.stringify(cli.messages)).not.toMatch(/accounts\.google\.com|antigravity\.google\//)
    expect(cli.messages.some((m) => m.type === 'session:engine-auth')).toBe(false)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'), 'utf8')).toContain(
      '"trigger":"output"',
    )
    // An absent token store remains signed out after a metadata refresh.
    expect(home.antigravityAccount()).toEqual({ loggedIn: false, error: null })
    expect(home.antigravityAccount(true)).toEqual({ loggedIn: false, error: null })
    expect(cli.session.nativeHooks).toBeUndefined()
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        },
        { timeout: 10000 },
      )
      .toBe(false)
  }, 40000)

  it('takes the authenticating state agy reports at start as loading a valid token, not as a sign-in request', async () => {
    const home = await import('./antigravity-home')
    signIn()
    const cli = await start()
    // The fake starts as agy 1.5.20 does: authenticating, initializing, idle.
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).length, { timeout: 15000 })
      .toBe(2)
    expect(cli.session.state).not.toBe('exited')
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
    await expect.poll(() => home.antigravityObservedSignIn(), { timeout: 15000 }).toBe(true)
  }, 40000)

  it('tells a chat whose agy never finishes starting with a token so, and keeps the account state', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-launch')
    signIn()
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    launch.setAntigravitySignInGraceForTests(300)
    try {
      const cli = await start({ prompt: false })
      const exit = exited(cli.session)
      await exit
      expect(cli.messages).toContainEqual(
        expect.objectContaining({ type: 'session:error', error: launch.ANTIGRAVITY_START_UNFINISHED }),
      )
      // The refusal promises the receipt: SessionEnd relay keeps the socket
      // until session:closed, which the finalizer sends after the error.
      const refusal = cli.messages.findIndex((m: { type?: string }) => m.type === 'session:error')
      expect(cli.messages[refusal]).toMatchObject({ awaitClosed: true })
      await vi.waitFor(() =>
        expect(cli.messages.slice(refusal)).toContainEqual(expect.objectContaining({ type: 'session:closed' })),
      )
      expect(cli.messages).not.toContainEqual(expect.objectContaining({ error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }))
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ reason: 'start refusal', trigger: 'start' }),
      )
      // A state alone does not prove a signed-out account: later chats are not locked out.
      expect(home.antigravityObservedSignIn()).not.toBe(false)
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('refuses at once, as signed out, an agy that is authenticating without a token in the shared home', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-launch')
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    // A long limit: the refusal must not wait for it.
    launch.setAntigravitySignInGraceForTests(60_000)
    try {
      const cli = await start({ prompt: false })
      await exited(cli.session)
      expect(cli.messages).toContainEqual(
        expect.objectContaining({ type: 'session:error', error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }),
      )
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ reason: 'sign-in refusal', trigger: 'token' }),
      )
      expect(home.antigravityObservedSignIn()).toBe(false)
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('keeps a started chat that stays quiet, also when a late authenticating status arrives', async () => {
    const launch = await import('./antigravity-launch')
    signIn()
    // Long enough for a loaded machine to relay agy's start states (each
    // status is its own relay process); the late state below waits longer.
    launch.setAntigravitySignInGraceForTests(1500)
    try {
      const cli = await start()
      // A token refresh or a stale status run after the start; then nothing more.
      cli.session.pty.write('/auth-stuck\r')
      await new Promise((resolve) => setTimeout(resolve, 3000))
      expect(cli.session.state).toBe('running')
      expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
      // Only the status line's shapes are recorded, no refusal.
      const diagnostic = path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl')
      expect(
        (fs.existsSync(diagnostic) ? rows(diagnostic) : []).filter(
          (row) =>
            ![
              'status line model',
              'status line cost',
              'status line shape',
              'gateway tool loading',
              'declared tools unknown',
            ].includes(String(row.reason)),
        ),
      ).toEqual([])
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('ends the turn without looping and still refuses tools when the Bridge hook route is down', async () => {
    const cli = await start()
    cli.session.pty.write('/relay-down\r')
    cli.session.pty.write('native\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end native')
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-stop-loops'), 'utf8')).toBe('0')
    await expect
      .poll(() => JSON.stringify(chat(cli.projection())), { timeout: 15000 })
      .toContain('Native tool denied by Bridge hook')
  }, 40000)

  it("gives each agy Bridge's settings with --settings and clears an older Bridge's keys from the shared file", async () => {
    const { prepareAntigravityHome, releaseAntigravityHomeForTests, writeAntigravitySessionSettings } =
      await import('./antigravity-home')
    const home = path.join(root, 'sandbox-home')
    const settings = path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    fs.mkdirSync(path.dirname(settings), { recursive: true })
    const oldSession = path.join(root, 'old-session')
    // What an older Bridge merged in, next to the administrator's own keys and rules.
    fs.writeFileSync(
      settings,
      JSON.stringify({
        showTips: true,
        agentMode: '',
        toolPermission: 'request-review',
        enableTerminalSandbox: false,
        permissions: { allow: ['mcp(bridge/*)', 'mcp(own/*)'], deny: ['command(*)', 'unsandboxed(*)'], ask: [] },
        statusLine: { type: 'command', command: 'replaced below' },
        trustedWorkspaces: ['/operator/project', oldSession],
      }),
    )
    fs.mkdirSync(path.join(home, '.bridge'), { recursive: true })
    fs.writeFileSync(path.join(home, '.bridge', 'trusted-sessions.json'), JSON.stringify({ dirs: [oldSession] }))
    releaseAntigravityHomeForTests()
    try {
      const { statusCommand } = prepareAntigravityHome(home)
      const shared = JSON.parse(fs.readFileSync(settings, 'utf8'))
      expect(shared).toEqual({
        showTips: true,
        permissions: { allow: ['mcp(own/*)'], deny: [], ask: [] },
        statusLine: { type: 'command', command: 'replaced below' },
        trustedWorkspaces: ['/operator/project'],
      })
      expect(statusCommand).toContain('agy-hook-Status')
      const dir = path.join(root, 'sandbox-session')
      fs.mkdirSync(dir, { recursive: true })
      const own = JSON.parse(fs.readFileSync(writeAntigravitySessionSettings(dir), 'utf8'))
      expect(own).toMatchObject({
        enableTerminalSandbox: false,
        toolPermission: 'request-review',
        statusLine: { command: expect.stringContaining('agy-hook-Status') },
        trustedWorkspaces: expect.arrayContaining([path.resolve(dir)]),
      })
      expect(own.permissions.deny).toContain('command(*)')
      expect(JSON.stringify(own)).not.toContain('unsandboxed')
      // The shared file is not touched again.
      expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual(shared)
    } finally {
      releaseAntigravityHomeForTests()
    }
  })

  it('keeps one sign-in for every session and across a server restart, never inside session data', async () => {
    const home = path.join(root, 'antigravity-home')
    const marker = `FAKE-AGY-CREDENTIAL-${Math.random().toString(36).slice(2)}`
    const first = await start({ dir: path.join(root, 'session-a') })
    expect(first.output()).toContain('signed-out')
    first.session.pty.write(`/login ${marker}\r`)
    await expect.poll(() => first.output(), { timeout: 15000 }).toContain('\r\nsigned-in')
    // A concurrent second chat sees the same account without signing in.
    const second = await start({ dir: path.join(root, 'session-b') })
    expect(second.output()).toContain('signed-in')
    first.session.pty.write('first text\r')
    second.session.pty.write('second text\r')
    await expect.poll(() => first.output(), { timeout: 15000 }).toContain('turn-end first text')
    await expect.poll(() => second.output(), { timeout: 15000 }).toContain('turn-end second text')
    for (const cli of [first, second]) {
      const exit = exited(cli.session)
      cli.session.pty.kill()
      await exit
    }
    // Container recreation: a new server process, the same volume directory.
    await closeServers()
    ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
    vi.resetModules()
    const third = await start({ dir: path.join(root, 'session-c') })
    expect(third.output()).toContain('signed-in')
    const sessionFiles = ['session-a', 'session-b', 'session-c'].flatMap((dir) => files(path.join(root, dir)))
    expect(sessionFiles.length).toBeGreaterThan(0)
    for (const file of sessionFiles) expect(fs.readFileSync(file, 'utf8')).not.toContain(marker)
    // Per-session data stays out of the shared home.
    for (const file of files(home)) expect(fs.readFileSync(file, 'utf8')).not.toContain('fake-local-secret')
    if (process.platform !== 'win32') {
      expect(fs.statSync(home).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.join(home, '.gemini', 'config', 'hooks.json')).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.join(root, 'session-a', '.bridge-agy-settings.json')).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.join(root, 'session-a', '.agents', 'mcp_config.json')).mode & 0o777).toBe(0o600)
    }
  }, 60000)

  it("lets a gateway tool call run as long as a Claude chat's, not agy's own 180 s", async () => {
    const cli = await start()
    const config = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, '.agents', 'mcp_config.json'), 'utf8'))
      .mcpServers.bridge
    const { MCP_TOOL_TIMEOUT_MS } = await import('./mcp-call-timeout')
    // agy reads mcp_config.json `timeoutSeconds` (0 or absent: its 180 s default).
    expect(config.timeoutSeconds).toBe(MCP_TOOL_TIMEOUT_MS / 1000)
    expect(config.timeoutSeconds).toBeGreaterThan(180)
  })

  it('gives agy the shared session context with the real client path in the file it reads', async () => {
    const cli = await start({ cwd: 'C:\\Users\\client\\project' })
    const context = fs.readFileSync(path.join(cli.session.settingsDir, 'GEMINI.md'), 'utf8')
    expect(context).toContain('## Working Directory\nC:\\Users\\client\\project')
    expect(context).toContain('Antigravity CLI runs in a Linux container on a server.')
    expect(context).toContain("the CLI's `~/.gemini`")
    expect(context).toContain('## Antigravity CLI runtime')
    expect(context).toContain('`mcp_bridge_`')
    expect(context).not.toContain('mcp__user-tools__')
    // Same source as every engine: the standing rules are one text.
    const { AGENT_TEAMS_REPORTING_CONTRACT } = await import('./bridge-default-claude-md')
    expect(context).toContain(AGENT_TEAMS_REPORTING_CONTRACT)
  }, 40000)

  it('shows a failed turn in the chat history and the error accounting, and ends the turn', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    h.apiErrors.mockClear()
    cli.session.pty.write('fail now\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1), { timeout: 15000 })
      .toMatchObject({ type: 'system', level: 'error', content: 'RESOURCE_EXHAUSTED (429): fake quota exceeded' })
    // The CLI's error step reaches the chat first; the Stop hook books the error.
    await expect
      .poll(() => h.apiErrors.mock.calls.at(-1)?.at(0), { timeout: 15000 })
      .toMatchObject({ engine: 'antigravity', errorType: '429', sessionId: cli.session.cliConversationId })
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    // A repeated hook adds no second note; the next turn still works.
    cli.session.pty.write('after error\r')
    await expect
      .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 15000 })
      .toBe('Fake response: after error')
    expect(chat(cli.projection()).filter((row) => row.level === 'error')).toHaveLength(1)
  }, 40000)

  it('delivers queued /rewind after a synthetic 429 leaves the busy footer until repaint', async () => {
    vi.stubEnv('FAKE_AGY_ERROR_RETAINED_BUSY', '1')
    const cli = await start()
    const { submitTextToSession, writeInputToSession } = await import('./session-io')
    const { sessionCliControl } = await import('./session-cli-control')
    const control = sessionCliControl(cli.session)!
    submitTextToSession(cli.session, 'fail quota', 'quota-turn')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1), { timeout: 15000 })
      .toMatchObject({ type: 'system', level: 'error', content: 'RESOURCE_EXHAUSTED (429): fake quota exceeded' })
    // The test watcher records its path; feed the rows as the production watcher does.
    control.transcript(chat(cli.projection()))
    await expect.poll(() => control.liveWork(), { timeout: 15000 }).toBeNull()
    // Reattach must preserve receipts, but must not resurrect a failed turn.
    control.replay()
    expect(cli.messages.findLast((message) => message.type === 'session:activity')).toMatchObject({ isWorking: false })
    submitTextToSession(cli.session, '/rewind', 'rewind-after-quota')
    await expect.poll(cli.output, { timeout: 12000 }).toContain('Rewind Conversation')
    expect(cli.messages.findLast((message) => message.id === 'rewind-after-quota')?.state).not.toBe('queued')
    // The native picker owns Enter; explicitly select the failed request.
    writeInputToSession(cli.session, '\x1b[A')
    writeInputToSession(cli.session, '\r')
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-rewound.txt')), { timeout: 10000 })
      .toBe(true)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-rewound.txt'), 'utf8')).toBe('0\n')
  }, 40000)

  it("does not end a turn whose output quotes agy's interrupt line", async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('say-interrupted\r')
    await expect
      .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 15000 })
      .toBe('Fake response: say-interrupted')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    expect(chat(cli.projection()).filter((row) => row.content === 'Interrupted by user')).toHaveLength(0)
  }, 40000)

  // `idle`: agy 1.5.20 live (02.12) sends no Stop hook after Ctrl+C, only its
  // idle status: Bridge's own Ctrl+C plus idle ends the turn. `hook`: Stop
  // USER_CANCELED (docs/hooks).
  // raw: the host's interrupt command or a key in the native console, a bare
  // Ctrl+C as session input instead of the Stop path.
  it.each(['hook', 'idle', 'raw'])(
    'interrupts a running turn (%s end) and keeps the CLI for the next turn',
    async (end) => {
      if (end !== 'hook') vi.stubEnv('FAKE_AGY_CANCEL', 'screen')
      const cli = await start()
      const { sessionCliControl } = await import('./session-cli-control')
      const { interruptClaudeTurn } = await import('./claude-turn')
      const { writeInputToSession } = await import('./session-io')
      cli.session.pty.write('slow\r')
      await expect
        .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-slow.running')), { timeout: 15000 })
        .toBe(true)
      expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
      if (end === 'raw') writeInputToSession(cli.session, '\x03')
      else
        interruptClaudeTurn(
          cli.session.id,
          () => cli.session,
          (_id, data) => writeInputToSession(cli.session, data),
        )
      await expect
        .poll(() => chat(cli.projection()).at(-1), { timeout: 15000 })
        .toMatchObject({ type: 'system', level: 'info', content: 'Interrupted by user', interruptedByUser: true })
      await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
      expect(cli.session.state).toBe('running')
      cli.session.pty.write('after interrupt\r')
      await expect
        .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 15000 })
        .toBe('Fake response: after interrupt')
      expect(chat(cli.projection()).filter((row) => row.content === 'Interrupted by user')).toHaveLength(1)
    },
    40000,
  )

  it('refuses a second server on the same Antigravity home and the operator home', async () => {
    const { prepareAntigravityHome, assertBridgeOwnedAntigravityHome } = await import('./antigravity-home')
    const home = path.join(root, 'antigravity-home')
    prepareAntigravityHome(home)
    const lock = JSON.parse(fs.readFileSync(path.join(home, 'bridge-antigravity.lock'), 'utf8'))
    ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
    // A live server in another container: its heartbeat is fresh.
    fs.writeFileSync(
      path.join(home, 'bridge-antigravity.lock'),
      JSON.stringify({ ...lock, host: 'another-container', pid: 1 }),
    )
    expect(() => prepareAntigravityHome(home)).toThrow('Another Bridge server already uses this Antigravity home')
    expect(() => assertBridgeOwnedAntigravityHome(root, root)).toThrow('operator home')
    expect(() => assertBridgeOwnedAntigravityHome(path.dirname(root), root)).toThrow('operator home')
    expect(() => assertBridgeOwnedAntigravityHome(path.join(root, '.kamin-bridge', 'antigravity'), root)).not.toThrow()
  })
})

describe('Antigravity engine card', () => {
  it("shows the model list, agy's own quota and default model before any chat, the same model a chat runs", async () => {
    const { antigravityCardDriver } = await import('../engine/card-drivers')
    const { prepareAntigravityHome } = await import('./antigravity-home')
    // The shared account is signed in (agy's token file; invented content).
    fs.writeFileSync(path.join(prepareAntigravityHome().appDir, 'antigravity-oauth-token'), 'fake-token')
    // Before any chat: the model list, agy's `/usage` and its `/model`.
    const first = await antigravityCardDriver.details(true)
    // The card counts model families, the selector's entries, not agy's
    // per-level variants (the fake lists 5 ids in 3 families).
    expect(first).toMatchObject({
      models: 3,
      defaultModel: 'fake-google-model',
      quotas: [
        { label: 'Fake weekly', description: 'Fake models — Fake weekly limit', remaining: 75, limit: 100, unit: '%' },
        { label: 'Fake hourly', description: 'Fake models — 5h', remaining: 50, limit: 100, unit: '%' },
      ],
    })
    expect(Date.parse(first.quotasAt!)).toBeGreaterThan(Date.now() - 60_000)
    // A chat without a model runs the model the card shows.
    const cli = await start({ model: null })
    await expect.poll(() => cli.session.model, { timeout: 15000 }).toBe('fake-google-model')
    // A model picked with agy's own `/model` is what it reports on a refresh.
    const settings = path.join(prepareAntigravityHome().appDir, 'settings.json')
    fs.writeFileSync(settings, JSON.stringify({ model: 'fake-flash' }))
    expect((await antigravityCardDriver.details(true)).defaultModel).toBe('fake-flash')
    // Signed out: the account's quotas go with it.
    const home = await import('./antigravity-home')
    home.observeAntigravitySignIn(false)
    expect(await antigravityCardDriver.details(false)).not.toHaveProperty('quotas')
  }, 40000)

  it("reads the quota buckets of agy's /usage JSON and ignores anything else", async () => {
    const { parseAgyUsage } = await import('./antigravity-usage')
    const answer = {
      num_turns: 0,
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Pool A',
              buckets: [
                { id: 'a_5h', name: 'A 5h', window: '5h', remaining_fraction: 1.2 },
                { id: 'a_x', name: 'A amount only', remaining_amount: 3 },
              ],
            },
          ],
        },
      },
    }
    expect(parseAgyUsage(`Loading...\n${JSON.stringify(answer)}`)).toEqual([
      { label: 'A 5h', description: 'Pool A — 5h', remaining: 100, limit: 100, unit: '%' },
    ])
    expect(parseAgyUsage('not json')).toEqual([])
  })

  it('never waits for or repeats a failing model list in a dashboard poll', async () => {
    const { antigravityCardDriver } = await import('../engine/card-drivers')
    const catalog = await import('./antigravity-catalog')
    // A CLI that cannot list: the account is signed out.
    vi.stubEnv('FAKE_AGY_SIGNED_OUT', '1')
    await expect(catalog.loadAntigravityModels()).rejects.toThrow('unavailable')
    // The CLI lists again, but within 30 s a poll and a read do not start it:
    // they would have found the list.
    vi.stubEnv('FAKE_AGY_SIGNED_OUT', '0')
    const started = Date.now()
    expect(await antigravityCardDriver.details(false)).not.toHaveProperty('models')
    await expect(catalog.loadAntigravityModels()).rejects.toThrow('unavailable')
    expect(Date.now() - started).toBeLessThan(2000)
    // An explicit refresh asks again and the card shows the list.
    expect(await antigravityCardDriver.details(true)).toMatchObject({ models: 3 })
  }, 40000)
})

describe('Antigravity reaches its prompt in a session directory', () => {
  const settingsFile = () => path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'settings.json')

  it('trusts the session directory for its own agy only and never extends the shared list', async () => {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    // An operator's own folder and key: the shared file stays exactly as it is.
    const shared = JSON.stringify({ trustedWorkspaces: [path.join(root, 'operator-project')], showTips: true })
    fs.writeFileSync(settingsFile(), shared)
    const a = path.join(root, 'session-a')
    const first = await start({ dir: a })
    // agy opened the folder without its trust question; nothing was typed into one.
    expect(first.output()).not.toContain('trust the contents')
    expect(fs.existsSync(path.join(a, 'fake-dialog-input.txt'))).toBe(false)
    const own = JSON.parse(fs.readFileSync(path.join(a, 'fake-session-settings.json'), 'utf8'))
    expect(own.trustedWorkspaces).toContain(path.resolve(a))
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe(shared)
  }, 60000)

  it('tells the chat about a question agy asks before its prompt, types nothing into it and stops agy', async () => {
    vi.stubEnv('FAKE_AGY_STARTUP_QUESTION', 'Enable the fake feature?')
    // A CLI held in its question ignores the polite stop: it still ends.
    vi.stubEnv('FAKE_AGY_HOLD_SIGNALS', '1')
    const cli = await start({ prompt: false })
    const exit = exited(cli.session)
    await expect
      .poll(() => cli.messages.find((m) => m.type === 'session:error')?.error, { timeout: 15000 })
      .toContain('("Enable the fake feature?")')
    await exit
    const dir = cli.session.settingsDir
    expect(fs.existsSync(path.join(dir, 'fake-dialog-input.txt'))).toBe(false)
    expect(rows(path.join(dir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
      expect.objectContaining({
        reason: 'question before the prompt',
        kind: 'permission',
        question: 'Enable the fake feature?',
      }),
    )
  }, 40000)

  it('ends a chat whose agy ignores the polite stop when the client ends the session', async () => {
    vi.stubEnv('FAKE_AGY_HOLD_SIGNALS', '1')
    const cli = await start()
    const core = await import('./session-core')
    const exit = exited(cli.session)
    core.destroySession(cli.session.id, 'explicit_end')
    await exit
    expect(core.sessions.has(cli.session.id)).toBe(false)
  }, 40000)
})

describe('Antigravity model and effort through its driver', { timeout: 0 }, () => {
  const write = (session: PtySession) => (text: string) => {
    session.pty.write(text)
    return true
  }
  const named = async (session: PtySession) =>
    expect.poll(() => session.cliConversationId, { timeout: 15000 }).toBeTruthy()

  it('launches with the variant id only, never Claude flags, and its effort is the variant level', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-pro-high',
      '--log-file',
      path.join(cli.session.settingsDir, 'cli-debug.log'),
    ])
    expect(cli.session.effort).toBe('high')
    const { antigravityDriver } = await import('./antigravity-launch')
    // Another engine's level does not move agy's variant on a switch.
    expect(antigravityDriver.switchEffort('max')).toBeUndefined()
    // No hidden Claude effort block on the next message.
    expect((await import('./effort-note')).takeEffortNote(cli.session, 'hello')).toBeNull()
  }, 40000)

  it('switches the effort variant live with /effort and refuses a level the model does not offer', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    await expect(antigravityDriver.changeSettings(cli.session, { effort: 'low' }, write(cli.session))).resolves.toEqual(
      {
        kind: 'applied',
      },
    )
    expect(cli.session).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
    // The CLI itself switched: its model is the variant now.
    await expect
      .poll(() => fs.readFileSync(path.join(cli.session.settingsDir, 'fake-model.txt'), 'utf8'), { timeout: 15000 })
      .toBe('fake-pro-low')
    const refused = await antigravityDriver.changeSettings(cli.session, { effort: 'xhigh' }, write(cli.session))
    expect(refused).toMatchObject({ kind: 'refused', reason: expect.stringContaining('does not offer xhigh') })
    expect(cli.session).toMatchObject({ model: 'fake-pro-low', effort: 'low', state: 'running' })
  }, 40000)

  it('changes neither model nor effort during a turn and keeps the turn running', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('slow\r')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBe('turn')
    const sent = vi.fn(() => true)
    expect(await antigravityDriver.changeSettings(cli.session, { effort: 'low' }, sent)).toMatchObject({
      kind: 'refused',
    })
    expect(await antigravityDriver.changeSettings(cli.session, { model: 'fake-flash' }, sent)).toMatchObject({
      kind: 'refused',
    })
    expect(sent).not.toHaveBeenCalled()
    expect(cli.session).toMatchObject({ model: 'fake-pro-high', effort: 'high', state: 'running' })
    // Between turns a model change is a restart with the new id (agy's live
    // `/model` would save it as the default of the shared home).
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-slow.running')), { timeout: 15000 })
      .toBe(true)
    cli.session.pty.write('\x03')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    expect(await antigravityDriver.changeSettings(cli.session, { model: 'fake-pro-medium' }, sent)).toEqual({
      kind: 'restart',
      model: 'fake-pro-medium',
      effort: 'medium',
    })
    expect(sent).not.toHaveBeenCalled()
  }, 40000)

  it('records a typed /effort in the chat state, as the selector does', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const notify = vi.fn()
    ;(await import('./typed-effort')).applyTypedEffort(cli.session, '/effort medium', notify)
    await expect.poll(() => notify.mock.calls.length, { timeout: 15000 }).toBe(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session:model-changed', model: 'fake-pro-medium', effort: 'medium' }),
    )
    expect(cli.session).toMatchObject({ model: 'fake-pro-medium', effort: 'medium' })
    expect(h.models.get(cli.session.cliConversationId!)).toBe('fake-pro-medium')
  }, 40000)

  it('resumes only a written conversation, and with the model last picked in it', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    const id = cli.session.cliConversationId!
    // Named at start, written by the first turn: an empty chat starts afresh.
    expect(antigravityDriver.hasNativeConversation!(cli.session.settingsDir, id)).toBe(false)
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    expect(antigravityDriver.hasNativeConversation!(cli.session.settingsDir, id)).toBe(true)
    h.models.set(id, 'fake-pro-low')
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const resumed = await start({ resume: cli.session, model: null })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-pro-low',
      '--conversation',
      id,
      '--log-file',
      path.join(resumed.session.settingsDir, 'cli-debug.log'),
    ])
    expect(resumed.session).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
  }, 40000)

  it('keeps the model a chat was started with across a resume that names none', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const id = cli.session.cliConversationId!
    // Kept from the first hook: a turn that fails before any answer leaves no row to read.
    expect(h.models.get(id)).toBe('fake-pro-high')
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    // A chat started before the model was kept: its last answer names the model.
    h.models.delete(id)
    const resumed = await start({ resume: cli.session, model: null })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv.slice(0, 2)).toEqual(['--model', 'fake-pro-high'])
    expect(resumed.session).toMatchObject({ model: 'fake-pro-high', effort: 'high' })
  }, 40000)

  it('repairs earlier imported user turns before agy opens the conversation, without a new delivery', async () => {
    const journal = await import('./antigravity-journal')
    const { wire } = await import('../native-format-map/protobuf')
    const { default: Database } = await import('better-sqlite3')
    type Row = { step_payload: Buffer }
    const dir = path.join(root, 'legacy-import')
    const entry = { type: 'user', uuid: 'legacy', timestamp: '2026-12-01T12:00:00Z', engine: 'codex' }
    const seeded = await journal.antigravityContinuation.seed!(
      { engine: 'antigravity', settingsDir: dir, model: null },
      [{ offset: 0, end: 100, entry: { ...entry, message: { role: 'user', content: 'earlier user text' } } } as never],
      { conversationId: 'legacy', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('not seeded')
    const file = journal.antigravityDatabase(seeded.nativeId)!
    const userInput = (payload: Buffer) => wire(wire(payload).find((field) => field.number === 19)!.value as Buffer)
    const db = new Database(file)
    try {
      // The former writer's text field: deprecated query=1 instead of user_response=2, no marker.
      const payload = Buffer.from((db.prepare('SELECT step_payload FROM steps WHERE idx=0').get() as Row).step_payload)
      payload[payload.indexOf(Buffer.from('earlier user text')) - 2] = 10
      db.prepare('UPDATE steps SET step_payload=? WHERE idx=0').run(payload)
      db.exec('DELETE FROM bridge_import_migrations')
      expect(userInput(payload).map((field) => field.number)).not.toContain(2)
    } finally {
      db.close()
    }
    const resumed = await start({
      resume: { settingsDir: dir, cliConversationId: seeded.nativeId } as unknown as PtySession,
      model: null,
      prompt: false,
    })
    const done = exited(resumed.session)
    resumed.session.pty.kill()
    await done
    const check = new Database(file, { readonly: true })
    try {
      const repaired = userInput(
        (check.prepare('SELECT step_payload FROM steps WHERE idx=0').get() as Row).step_payload,
      )
      expect(repaired.map((field) => field.number)).toEqual([2, 3])
      expect(String(repaired[0]!.value)).toBe('earlier user text')
    } finally {
      check.close()
    }
  }, 40000)

  it('starts the pinned agy outside the dev harness, and PATH agy without a pinned path', async () => {
    const catalog = await import('./antigravity-catalog')
    const dev = process.env.BRIDGE_DEV_FAKE_CLI
    try {
      process.env.BRIDGE_DEV_FAKE_CLI = '0'
      process.env.BRIDGE_AGY_CLI = '/usr/local/bin/agy'
      expect(catalog.antigravityProcess().command).toBe('/usr/local/bin/agy')
      expect(catalog.antigravityProcess().prefix).toEqual([])
      delete process.env.BRIDGE_AGY_CLI
      expect(catalog.antigravityProcess().command).toBe(process.platform === 'win32' ? 'agy.cmd' : 'agy')
    } finally {
      delete process.env.BRIDGE_AGY_CLI
      if (dev === undefined) delete process.env.BRIDGE_DEV_FAKE_CLI
      else process.env.BRIDGE_DEV_FAKE_CLI = dev
    }
  })

  it("takes an effort picked before agy is up as a launch flag, also on agy's default model", async () => {
    vi.stubEnv('FAKE_AGY_DEFAULT_MODEL', 'fake-pro-high')
    const { antigravityDriver } = await import('./antigravity-launch')
    // A chat agy has not named yet (still starting): nothing to lose, not refused.
    const starting = {
      model: null,
      effort: null,
      cliConversationId: null,
      isRestarting: false,
    } as unknown as PtySession
    const write = vi.fn(() => true)
    expect(await antigravityDriver.changeSettings(starting, { effort: 'low' }, write)).toEqual({
      kind: 'restart',
      model: null,
      effort: 'low',
    })
    expect(write).not.toHaveBeenCalled()
    // The restart passes no `--effort` (agy refuses it for a model without
    // variants); the level waits until agy's /model names the model (the
    // status line of agy 1.5.21 has `model: null` before a turn).
    const cli = await start({ model: null, effort: 'low' })
    const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual(['--log-file', path.join(cli.session.settingsDir, 'cli-debug.log')])
    // agy's default has a low variant: switched in place with `/effort`.
    await expect.poll(() => cli.session.model, { timeout: 15000 }).toBe('fake-pro-low')
    expect(cli.session.effort).toBe('low')
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:model-changed', model: 'fake-pro-low', effort: 'low' }),
    )
  }, 40000)

  it('keeps a chat whose default model has no variant for an effort picked before agy named it', async () => {
    // fake-google-model, the fake's default, has no effort variants.
    const cli = await start({ model: null, effort: 'low' })
    await expect.poll(() => cli.session.model, { timeout: 15000 }).toBe('fake-google-model')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(cli.session.state).toBe('running')
    expect(cli.session.effort).toBeNull()
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
    expect(cli.output()).not.toContain('/effort')
    // The engine card reads the same value.
    expect((await import('./antigravity-default-model')).antigravityDefaultModel()?.id).toBe('fake-google-model')
  }, 40000)

  it("reads agy's default model from its /model command (agy 1.5.21 output)", async () => {
    const { parseAgyModelCommand } = await import('./antigravity-default-model')
    expect(
      parseAgyModelCommand(
        '{"conversation_id":"","status":"SUCCESS","response":"invented-model-high\\tInvented (High)\\n","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"command":{"name":"model","data":{"id":"invented-model-high","label":"Invented (High)","effort":"high","is_default":false}}}',
      ),
    ).toBe('invented-model-high')
    expect(parseAgyModelCommand('{"status":"ERROR","command":{"name":"model","data":{"id":"x"}}}')).toBeUndefined()
    expect(parseAgyModelCommand('{"status":"SUCCESS","command":{"name":"usage","data":{"id":"x"}}}')).toBeUndefined()
    expect(parseAgyModelCommand('not json')).toBeUndefined()
  })

  it('groups the selector list by model family with its effort levels (agy 1.5.20 names)', async () => {
    const { agyModelEntries } = await import('./antigravity-models')
    const live = [
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
      { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
      { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    ]
    expect(agyModelEntries(live, 'gemini-4-neon-high')).toEqual([
      {
        id: 'gemini-4-neon',
        model: 'gemini-4-neon-high',
        displayName: 'Gemini 4 Neon',
        description: '',
        isDefault: true,
        defaultReasoningEffort: 'high',
        reasoningEfforts: ['low', 'high', 'xhigh'],
        // Level → the variant a pick of that level runs: the client switches
        // variants from it without knowing agy's id scheme.
        efforts: { low: 'gemini-4-neon-low', high: 'gemini-4-neon-high', xhigh: 'gemini-4-neon-xhigh' },
      },
      expect.objectContaining({
        id: 'gemini-4-carbon',
        model: 'gemini-4-carbon-medium',
        isDefault: false,
        reasoningEfforts: ['low', 'medium'],
        efforts: { low: 'gemini-4-carbon-low', medium: 'gemini-4-carbon-medium' },
      }),
      expect.objectContaining({
        id: 'gemini-pro-orchestrator-neon',
        model: 'gemini-pro-orchestrator-neon',
        displayName: 'Orchestrator (Neon)',
        defaultReasoningEffort: null,
        reasoningEfforts: [],
        // No levels: an empty map, so the client offers none rather than guessing.
        efforts: {},
      }),
      expect.objectContaining({ id: 'claude-opus-5-5', model: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5' }),
    ])
  })

  it('answers engine:models from the driver and refuses an engine without a list', async () => {
    const { handleAgentWsMessage } = await import('./session-ws-agent')
    const frames: Array<Record<string, unknown>> = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (f: string) => frames.push(JSON.parse(f)) }
    const deps = { getDefaultEngine: async () => 'claude' as const }
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'antigravity' }, 'tok', deps)
    const reply = frames.find((f) => f.type === 'engine:models')!
    expect(reply.engine).toBe('antigravity')
    expect(reply.error).toBeUndefined()
    expect(reply.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'fake-pro', reasoningEfforts: ['low', 'medium', 'high'] }),
        expect.objectContaining({ id: 'fake-flash', model: 'fake-flash' }),
      ]),
    )
    // Without `preferences` the reply is the list alone; the one marked request
    // of a menu opening also carries the engines and their sign-in state.
    expect(frames.some((f) => f.type === 'agent:preferences')).toBe(false)
    frames.length = 0
    const { ClaudeAuthMonitor } = await import('../engine/engine-auth')
    const account = { loggedIn: true, email: null, planType: null, accountType: null, pendingLogin: null, error: null }
    const signedIn = {
      ...deps,
      claude: new ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} }),
      runtime: () =>
        ({
          availability: async () => ({ available: true, version: '0.160.1', reason: null }),
          accountStatus: async () => account,
          knownAccount: () => account,
        }) as never,
    }
    await handleAgentWsMessage(
      ws as never,
      { type: 'engine:models', engine: 'antigravity', preferences: true },
      'tok',
      signedIn,
    )
    const prefs = frames.find((f) => f.type === 'agent:preferences') as { engines?: Array<{ id: string }> } | undefined
    expect(prefs?.engines?.map((e) => e.id)).toEqual(['claude', 'codex', 'antigravity'])
    frames.length = 0
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'nope' }, 'tok', deps)
    expect(frames.find((f) => f.type === 'engine:models')).toMatchObject({ engine: null, error: 'Unknown engine' })
    frames.length = 0
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'antigravity' }, null, deps)
    expect(frames.find((f) => f.type === 'engine:models')).toMatchObject({ error: 'Invalid token' })
  })

  it('reads the model list and the fake CLI refuses the flags agy 1.5.20 refuses', async () => {
    const catalog = await import('./antigravity-catalog')
    const { agyVariant } = await import('./antigravity-models')
    expect((await catalog.loadAntigravityModels()).map((m) => m.id)).toContain('fake-pro-medium')
    expect(agyVariant(catalog.cachedAntigravityModels()!, 'fake-pro-high', 'low')).toBe('fake-pro-low')
    expect(agyVariant(catalog.cachedAntigravityModels()!, 'fake-flash', 'low')).toBeNull()
    const { execFile } = await import('node:child_process')
    const cli = catalog.antigravityProcess()
    const run = (args: string[]) =>
      new Promise<string>((resolve) =>
        execFile(cli.command, [...cli.prefix, ...args], { env: cli.env, cwd: root }, (_e, _o, stderr) =>
          resolve(String(stderr)),
        ),
      )
    expect(await run(['--model', 'fake-pro-high', '--effort', 'low'])).toContain(
      '--model fake-pro-high conflicts with --effort=low',
    )
    expect(await run(['--effort', 'turbo'])).toContain('invalid --effort "turbo"')
    expect(await run(['--model', 'fake-flash', '--effort', 'low'])).toContain(
      '--effort is not supported for model "fake-flash"',
    )
  }, 40000)
})

describe('Antigravity permission modes, launch flags and native data', { timeout: 0 }, () => {
  it.each([
    ['plan', 'plan'],
    ['acceptEdits', 'accept-edits'],
    ['auto', 'auto'],
  ])(
    'launches %s as agy --mode %s, then the debug log and session flags, and reports the modes',
    async (mode, flag) => {
      vi.stubEnv('BRIDGE_CLI_DEBUG_LOG', '')
      const cli = await start({ config: { permissionMode: mode, extraArgs: ['--add-dir', '/fake/extra'] } })
      const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
      expect(argv).toEqual([
        '--mode',
        flag,
        '--model',
        'fake-google-model',
        '--log-file',
        path.join(cli.session.settingsDir, 'cli-debug.log'),
        '--add-dir',
        '/fake/extra',
      ])
      const { AGY_PERMISSION_MODES } = await import('./antigravity-launch')
      expect(cli.session.permissionModes).toEqual(AGY_PERMISSION_MODES)
      const { publishClaudePermissions } = await import('./claude-permissions')
      publishClaudePermissions(cli.session)
      expect(cli.messages.filter((m) => m.type === 'session:claude-permissions').at(-1)).toMatchObject({
        available: ['default', 'acceptEdits', 'auto', 'plan'],
        selected: mode,
        requested: mode,
      })
      const { engineModeChangeBlocker } = await import('./permission-modes')
      expect(engineModeChangeBlocker(cli.session, 'bypassPermissions')).toBe('This engine has no such permission mode.')
      expect(engineModeChangeBlocker(cli.session, 'acceptEdits')).toBeUndefined()
      expect(engineModeChangeBlocker(cli.session, 'default')).toBeUndefined()
    },
    40000,
  )

  it("publishes the account's quota windows to the chat's limits row, at start and after a turn", async () => {
    const cli = await start()
    const usages = () => cli.messages.filter((m) => m.type === 'session:usage')
    await expect.poll(() => usages().length, { timeout: 15000 }).toBeGreaterThan(0)
    expect(usages()[0]).toMatchObject({
      sessionId: cli.session.id,
      usage: {
        engine: 'antigravity',
        model: 'fake-google-model',
        windows: [
          { id: 'seven_day', percent: 25, resetsAt: '2099-01-01T05:00:00.000Z' },
          { id: 'five_hour', percent: 50, resetsAt: '2099-01-01T05:00:00.000Z' },
        ],
      },
    })
    const before = usages().length
    cli.session.pty.write('hello\r')
    await expect.poll(() => usages().length, { timeout: 15000 }).toBeGreaterThan(before)
  }, 40000)

  it('keeps the title source and journal together when /clear crosses the title poll deadline', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 15000,
      })
      .toBe('Fake response: first text')
    const { sessionCliControl } = await import('./session-cli-control')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    const first = cli.session.cliConversationId!
    const next = '00000000-0000-4000-8000-000000000003'
    const { prepareAntigravityHome } = await import('./antigravity-home')
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(path.join(prepareAntigravityHome().appDir, 'conversation_summaries.db'))
    try {
      db.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)')
      const put = db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, title) VALUES (?, ?)')
      put.run(first, 'Title A')
      put.run(next, 'Title B')
    } finally {
      db.close()
    }
    const baseline = Date.now() + 1_000_000
    let now = baseline
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await cli.session.nativeHooks?.('Status', { conversationId: first, agent_state: 'idle' })
    expect(cli.session.sessionTitle).toBe('Title A')
    now = baseline + 1999
    const write = fs.writeFileSync
    let crossed = false
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      // The outgoing drain has finished; the incoming drain has not begun.
      if (String(file).endsWith(`.bridge-agy-transcript-${next}.json`)) {
        now = baseline + 2001
        crossed = true
      }
      return write(file, ...args)
    })
    const before = cli.messages.length
    cli.session.pty.write('/clear\r')
    await cli.session.nativeHooks?.('Status', { conversationId: next, agent_state: 'idle' })
    expect(crossed).toBe(true)
    expect(
      cli.messages
        .slice(before)
        .filter((m) => m.type === 'session:title')
        .map((m) => m.title),
    ).toEqual(['Title B'])
    const { nativeTranscriptPath } = await import('../conversation/conversation')
    const projected = nativeTranscriptPath({ settingsDir: cli.session.settingsDir, nativeId: next })!
    expect(
      rows(projected)
        .filter((r) => r.type === 'ai-title')
        .map((r) => r.aiTitle),
    ).toEqual(['Title B'])
  }, 60000)

  it('follows the native conversation title in the tab and projected history', async () => {
    vi.stubEnv('FAKE_AGY_TITLE', '1')
    const cli = await start()
    for (const text of ['first title', 'renamed title']) {
      cli.session.pty.write(`${text}\r`)
      await expect.poll(() => cli.session.sessionTitle, { timeout: 15000 }).toBe(`Conversation ${text}`)
      expect(cli.messages.filter((m) => m.type === 'session:title').at(-1)?.title).toBe(`Conversation ${text}`)
      expect(
        rows(cli.projection())
          .filter((r) => r.type === 'ai-title')
          .at(-1)?.aiTitle,
      ).toBe(`Conversation ${text}`)
    }
  }, 40000)

  it('closes a long compact refusal before the next successful receipt (rev59-3)', async () => {
    vi.stubEnv('FAKE_AGY_LONG_REFUSAL', '1')
    const cli = await start()
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'empty', '/compact', 1)
    cli.session.pty.write('/compact\r')
    const receipt = (id: string) => cli.messages.find((m) => m.type === 'session:submission' && m.id === id)
    await expect.poll(() => receipt('empty'), { timeout: 15000 }).toMatchObject({ state: 'cancelled' })
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    trackTerminalCommand(cli.session, 'success', '/compact', 2)
    cli.session.pty.write('/compact\r')
    await expect.poll(() => receipt('success'), { timeout: 15000 }).toMatchObject({ committed: true })
  }, 40000)

  it('does not attribute an old refusal repaint to a successful compact (rev59-3)', async () => {
    vi.stubEnv('FAKE_AGY_REFUSAL_REPAINT', '1')
    const cli = await start()
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'empty', '/compact', 1)
    cli.session.pty.write('/compact\r')
    const receipts = () => cli.messages.filter((m) => m.type === 'session:submission')
    await expect
      .poll(() => receipts(), { timeout: 15000 })
      .toContainEqual(expect.objectContaining({ id: 'empty', state: 'cancelled' }))
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    trackTerminalCommand(cli.session, 'success', '/compact', 2)
    cli.session.pty.write('/compact\r')
    await expect
      .poll(() => receipts().find((m) => m.id === 'success'), { timeout: 15000 })
      .toMatchObject({ committed: true })
  }, 40000)

  it('accounts for the tokens of the native compaction step without inventing its model', async () => {
    const cli = await start()
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    cli.session.pty.write('/compact\r')
    const compactUsage = () =>
      rows(cli.projection())
        .filter((row) => row.subtype === 'api_usage')
        .at(-1)
    await expect.poll(compactUsage, { timeout: 15000 }).toMatchObject({
      engine: 'antigravity',
      usageKind: 'service',
      usage: { input_tokens: 3616, cache_read_input_tokens: 21378, output_tokens: 635 },
    })
    expect(compactUsage().model).toBeUndefined()
  }, 40000)

  it('shows the native quota countdown when the quota command has no reset date', async () => {
    vi.stubEnv('FAKE_AGY_QUOTA_COUNTDOWN', '1')
    const before = Date.now()
    const cli = await start()
    cli.session.pty.write('hello\r')
    const windows = () => cli.messages.filter((m) => m.type === 'session:usage').at(-1)?.usage?.windows
    await expect.poll(() => windows()?.every((w: any) => w.resetsAt), { timeout: 15000 }).toBe(true)
    for (const w of windows()) {
      const delay = w.id === 'seven_day' ? 3600_000 : 600_000
      expect(Date.parse(w.resetsAt)).toBeGreaterThanOrEqual(before + delay)
      expect(Date.parse(w.resetsAt)).toBeLessThanOrEqual(Date.now() + delay)
    }
  }, 40000)

  it("compacts at Claude chats' point and makes it the context meter's 100%", async () => {
    const { autoCompactThreshold } = await import('./auto-compact')
    const cli = await start()
    const point = autoCompactThreshold(null)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-auto-compact.txt'), 'utf8')).toBe(String(point))
    await expect
      .poll(() => cli.messages.find((m) => m.type === 'session:usage')?.usage?.autoCompactAt, { timeout: 15000 })
      .toBe(point)
  }, 40000)

  it("compacts a model with a window smaller than Bridge's within that window from its next launch", async () => {
    const { autoCompactThreshold } = await import('./auto-compact')
    vi.stubEnv('FAKE_AGY_CONTEXT', '1')
    vi.stubEnv('FAKE_AGY_CONTEXT_SIZE', '200000')
    const cli = await start({ config: { model: 'fake-flash' } })
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    await expect
      .poll(() => cli.messages.filter((m) => m.type === 'session:usage').at(-1)?.usage?.contextWindowSize, {
        timeout: 15000,
      })
      .toBe(200000)
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const next = await start({ config: { model: 'fake-flash' } })
    const point = autoCompactThreshold(200000)
    expect(point).toBeLessThan(autoCompactThreshold(null))
    expect(fs.readFileSync(path.join(next.session.settingsDir, 'fake-auto-compact.txt'), 'utf8')).toBe(String(point))
    await expect
      .poll(() => next.messages.find((m) => m.type === 'session:usage')?.usage?.autoCompactAt, { timeout: 15000 })
      .toBe(point)
  }, 60000)

  it('resumes a conversation in its confirmed acceptEdits mode', async () => {
    const cli = await start()
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    const id = cli.session.cliConversationId!
    const { retainModeSelection } = await import('./permission-selections')
    retainModeSelection('fixture', id, 'acceptEdits', [cli.session.settingsDir, id])
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const resumed = await start({ resume: cli.session })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toContain('--conversation')
    expect(argv.slice(argv.indexOf('--mode'), argv.indexOf('--mode') + 2)).toEqual(['--mode', 'accept-edits'])
    expect(resumed.session.state).toBe('running')
    const { publishClaudePermissions } = await import('./claude-permissions')
    publishClaudePermissions(resumed.session)
    expect(resumed.messages.filter((m) => m.type === 'session:claude-permissions').at(-1)).toMatchObject({
      available: ['default', 'acceptEdits', 'auto', 'plan'],
      selected: 'acceptEdits',
    })
  }, 40000)

  it('in plan runs only the gateway tools marked read-only: a write is refused, a read reaches the client', async () => {
    const cli = await start({ config: { permissionMode: 'plan' } })
    cli.session.pty.write('tool write\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end tool write')
    expect(cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Write')).toBe(false)
    cli.session.pty.write('tool read\r')
    await expect
      .poll(() => cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Read'), { timeout: 15000 })
      .toBe(true)
    const { sessionToolReadOnly } = await import('./mcp-session-catalog')
    expect(sessionToolReadOnly(cli.session, 'Read')).toBe(true)
    expect(sessionToolReadOnly(cli.session, 'Bash')).toBe(false)
    // An external tool carries no read-only annotation: plan refuses it.
    expect(sessionToolReadOnly(cli.session, 'ClientLookup')).toBe(false)
    // agy records each request as its "/plan" command; the chat shows the user's text.
    const users = () =>
      fs.existsSync(cli.projection())
        ? chat(cli.projection())
            .filter((row) => row.type === 'user' && row.message.content[0]?.type === 'text')
            .map((row) => row.message.content[0].text)
        : []
    await expect.poll(users, { timeout: 15000 }).toEqual(['tool write', 'tool read'])
  }, 40000)

  it('in default passes a write to the client permission policy', async () => {
    const cli = await start()
    cli.session.pty.write('tool write\r')
    await expect
      .poll(() => cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Write'), { timeout: 15000 })
      .toBe(true)
  }, 40000)

  it('runs agy own review by default and refuses a session flag that contradicts the picked mode', async () => {
    const plain = await start()
    const argv = JSON.parse(fs.readFileSync(path.join(plain.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-google-model',
      '--log-file',
      path.join(plain.session.settingsDir, 'cli-debug.log'),
    ])
    await expect(
      start({
        dir: path.join(root, 'conflict'),
        config: { permissionMode: 'plan', extraArgs: ['--mode', 'auto'] },
      }),
    ).rejects.toThrow('Conflicting launch flags')
    await expect(
      start({ dir: path.join(root, 'foreign-log'), config: { extraArgs: ['--log-file=/tmp/foreign.log'] } }),
    ).rejects.toThrow('The session owns its Antigravity log file.')
  }, 40000)

  it('keeps a mode picked before agy named the conversation for its cold resume', async () => {
    const cli = await start({ config: { permissionMode: 'plan' } })
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 15000 }).toBeTruthy()
    const { restoredClaudeMode } = await import('./permission-selections')
    expect(
      restoredClaudeMode(cli.session.tokenId, cli.session.cliConversationId!, cli.session.settingsDir, (id) => id),
    ).toBe('plan')
  }, 40000)

  it('deletes a conversation this session directory ran from the shared home, and no other', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 15000 }).toBeTruthy()
    const id = cli.session.cliConversationId!
    const app = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli')
    await expect.poll(() => fs.existsSync(path.join(app, 'brain', id)), { timeout: 15000 }).toBe(true)
    const { antigravityDriver } = await import('./antigravity-launch')
    const other = '00000000-0000-4000-8000-000000000000'
    fs.mkdirSync(path.join(app, 'brain', other), { recursive: true })
    // Not this directory's conversation: nothing is run.
    await antigravityDriver.forgetNative!(cli.session.settingsDir, other)
    expect(fs.existsSync(path.join(app, 'brain', other))).toBe(true)
    await expect.poll(() => fs.existsSync(`${cli.projection()}.steps`), { timeout: 15000 }).toBe(true)
    // As in deleteSessionData, the conversation's session has ended first: on
    // Windows a running agy holds its database open and clean cannot remove it.
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    await antigravityDriver.forgetNative!(cli.session.settingsDir, id)
    expect(fs.existsSync(path.join(app, 'brain', id))).toBe(false)
    expect(fs.existsSync(`${cli.projection()}.steps`)).toBe(false)
    expect(fs.readFileSync(path.join(app, 'fake-cleaned.txt'), 'utf8')).toBe(`${id}\n`)
    // Repeated (agy: "not found"): nothing left to delete, not a failure.
    await antigravityDriver.forgetNative!(cli.session.settingsDir, id)
  }, 40000)

  it('fails the deletion when agy cannot delete the conversation, keeping its data', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 15000 }).toBeTruthy()
    const id = cli.session.cliConversationId!
    const app = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli')
    await expect.poll(() => fs.existsSync(path.join(app, 'conversations', `${id}.db`)), { timeout: 15000 }).toBe(true)
    vi.stubEnv('FAKE_AGY_CLEAN_FAIL', '1')
    const { antigravityDriver } = await import('./antigravity-launch')
    await expect(antigravityDriver.forgetNative!(cli.session.settingsDir, id)).rejects.toThrow(
      'Antigravity could not delete this conversation',
    )
    expect(fs.existsSync(path.join(app, 'conversations', `${id}.db`))).toBe(true)
    expect(fs.existsSync(path.join(app, 'brain', id))).toBe(true)
  }, 40000)
})
