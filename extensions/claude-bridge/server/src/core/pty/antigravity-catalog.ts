// The agy CLI of the server's shared home and its model list (`agy models`:
// one `<id>\t<name>` line per model; a list of the account, not a model turn).
import fs from 'node:fs'
import { engineNetworkEnvironment } from '../network/environment'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { AGY_CLI_ENV, agyCommand } from '../engine/antigravity-cli'
import { engineDescriptor } from '../engine/engines'
import { devCli } from './dev-cli'
import { buildInteractiveEnv } from './session-env'
import { ANTIGRAVITY_SIGN_IN_REQUIRED, antigravityAccount, prepareAntigravityHome } from './antigravity-home'
import { agyProcessStarted } from './antigravity-forget'
import { observationTime } from '../engine/observation'
import { APP_ROOT } from '../utils/app-root'
import { registeredTimers } from '../utils/registered-timers'
import { modelCatalogChanged } from './model-catalog-events'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.antigravity-catalog')

export type AgyModel = { id: string; name: string }

/** `agy models` output: `<id>\t<name>` per model, after a progress line. */
export function parseAgyModels(stdout: string): AgyModel[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [id, name] = line.split('\t')
    return id && name && /^[\w.-]+$/.test(id) ? [{ id, name: name.trim() }] : []
  })
}

/** The agy command of every Bridge process of this engine (chats, `agy models`,
 *  `-p` answers, the card's version probe): the fake agy under the isolated dev
 *  harness (test-support/run.mjs), as Claude's probe runs its fake; else the
 *  pinned binary the image names (BRIDGE_AGY_CLI, agyCommand); else `agy` from PATH. */
export function antigravityCli(): { command: string; prefix: string[] } {
  const developmentCli = devCli()
  if (!developmentCli) {
    if (process.env[AGY_CLI_ENV]?.trim()) return { command: agyCommand(), prefix: [] }
    return { command: process.platform === 'win32' ? 'agy.cmd' : 'agy', prefix: [] }
  }
  const fixture = path.join(APP_ROOT, 'test-support/fake-antigravity.mjs')
  if (!fs.existsSync(fixture)) throw new Error('Antigravity fake CLI unavailable')
  return { command: developmentCli.command, prefix: [fixture] }
}

/** The CLI and the environment of the server's shared agy home. */
export function antigravityProcess(): { command: string; prefix: string[]; env: Record<string, string> } {
  const { home, appDir } = prepareAntigravityHome()
  const cli = antigravityCli()
  const env: Record<string, string> = { ...buildInteractiveEnv(), ...engineDescriptor('antigravity').cli.env }
  // The server's shared home: one sign-in for the server.
  env.HOME = home
  env.USERPROFILE = home
  env.ANTIGRAVITY_APP_DATA_DIR = appDir
  // agy is written in Go, not Node: it gets the trusted CA of Bridge under its own
  // name too (AGY_CA_CERT, from the binary), as Codex does with CODEX_CA_CERTIFICATE.
  engineNetworkEnvironment('antigravity', env)
  return { ...cli, env }
}

const AGY_COMMAND_LIMIT_MS = 30_000
const AGY_KILL_GRACE_MS = 3_000
/** Output still in the pipes when agy exits gets this long to arrive. */
const AGY_CLOSE_GRACE_MS = 2_000
let commands: Promise<unknown> = Promise.resolve()

export type BoundedCommandLimits = { limitMs: number; killGraceMs: number; closeGraceMs: number }

/** Runs a command and settles once the command itself is done, not once every
 *  holder of its stdout is: a descendant that inherited the pipe (a helper or
 *  server agy may leave) would otherwise keep it open past any kill. After the
 *  exit the pipes get `closeGraceMs` to drain and are then closed. Past
 *  `limitMs` the command gets SIGTERM, `killGraceMs` later SIGKILL; a deadline
 *  after both settles it even if no exit is ever reported. */
export function runBoundedCommand(
  command: string,
  args: string[],
  env: Record<string, string>,
  limits: BoundedCommandLimits,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false
    const timers: NodeJS.Timeout[] = []
    const after = (ms: number, run: () => void) => {
      // An exit reported after the deadline settled the command needs nothing.
      if (settled) return
      const timer = setTimeout(run, ms)
      timer.unref()
      timers.push(timer)
    }
    const finish = (error: Error | null, stdout: string) => {
      if (settled) return
      settled = true
      for (const timer of timers) clearTimeout(timer)
      if (error) reject(error)
      else resolve(stdout)
    }
    const child = execFile(
      command,
      args,
      { env, timeout: limits.limitMs, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => finish(error, String(stdout)),
    )
    // Closing the pipes ends execFile's wait for them; it then reports what arrived.
    const closePipes = () => {
      child.stdout?.destroy()
      child.stderr?.destroy()
    }
    child.once('exit', () => after(limits.closeGraceMs, closePipes))
    after(limits.limitMs + limits.killGraceMs, () => {
      if (child.exitCode === null && child.signalCode !== 'SIGKILL') child.kill('SIGKILL')
    })
    after(limits.limitMs + limits.killGraceMs + limits.closeGraceMs, () => {
      closePipes()
      finish(new Error(`${command} did not finish within ${limits.limitMs} ms`), '')
    })
  })
}

/** One short agy command of the shared home (`models`, `-p /usage`, `-p /model`)
 *  and its stdout. They run one at a time: each starts the 280 MB CLI, and two
 *  agy started in one second write into one log file. The next one starts when
 *  agy is done (runBoundedCommand), whatever it left running. */
export function runAntigravityCommand(args: string[]): Promise<string> {
  const run = commands.then(() => {
    const cli = antigravityProcess()
    const release = agyProcessStarted()
    return runBoundedCommand(cli.command, [...cli.prefix, ...args], cli.env, {
      limitMs: AGY_COMMAND_LIMIT_MS,
      killGraceMs: AGY_KILL_GRACE_MS,
      closeGraceMs: AGY_CLOSE_GRACE_MS,
    }).finally(release)
  })
  commands = run.catch(() => {})
  return run
}

const CATALOG_TTL_MS = 10 * 60_000
/** A failed read (signed out, no network) is not retried for this long: a
 *  polling dashboard must not start the 280 MB CLI on every request. */
const FAILURE_TTL_MS = 30_000
type ModelObservation = { at: number; observedAt: string; models: AgyModel[] }
let catalog: ModelObservation | undefined
let failedAt = 0
let loading: Promise<ModelObservation> | undefined

/** @lintignore Used only through a dynamic import, which knip does not follow. */
export function antigravityModelObservation(): ModelObservation | undefined {
  return catalog
}

/** The last list read, while fresh; null before the first read. */
export function cachedAntigravityModels(): AgyModel[] | null {
  return catalog && Date.now() - catalog.at < CATALOG_TTL_MS ? catalog.models : null
}

/** The last list ever read, however old (the engine card shows it while a
 *  fresh read runs in the background); null before the first read. */
export function lastAntigravityModels(): AgyModel[] | null {
  return catalog?.models ?? null
}

/** `agy models` of the shared account; one read at a time, kept 10 minutes.
 *  Within 30 s of a failure it fails at once, unless `fresh` asks again. */
export async function loadAntigravityModels(fresh = false): Promise<AgyModel[]> {
  return (await loadAntigravityModelObservation(fresh)).models
}

/** Why there is no list: the person can act on a missing sign-in. */
const unlisted = () =>
  new Error(
    antigravityAccount().loggedIn === false ? ANTIGRAVITY_SIGN_IN_REQUIRED : 'Antigravity model list is unavailable',
  )

export function loadAntigravityModelObservation(fresh = false): Promise<ModelObservation> {
  const cached = fresh ? null : cachedAntigravityModels()
  if (cached) return Promise.resolve(catalog!)
  if (!fresh && !loading && Date.now() - failedAt < FAILURE_TTL_MS) return Promise.reject(unlisted())
  loading ??= runAntigravityCommand(['models'])
    .then(parseAgyModels, () => [])
    .then((models) => {
      if (!models.length) {
        failedAt = Date.now()
        throw unlisted()
      }
      failedAt = 0
      const observation = { at: Date.now(), observedAt: observationTime(), models }
      catalog = observation
      modelCatalogChanged()
      return observation
    })
    .finally(() => (loading = undefined))
  return loading
}

export function resetAntigravityModelsForTests(): void {
  catalog = undefined
  failedAt = 0
  loading = undefined
}
