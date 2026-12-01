// The agy CLI of the server's shared home and its model list (`agy models`:
// one `<id>\t<name>` line per model; a list of the account, not a model turn).
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { engineDescriptor } from '../engine/engines'
import { devCli } from './dev-cli'
import { buildInteractiveEnv } from './session-env'
import { prepareAntigravityHome } from './antigravity-home'

export type AgyModel = { id: string; name: string }

/** `agy models` output: `<id>\t<name>` per model, after a progress line. */
export function parseAgyModels(stdout: string): AgyModel[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const [id, name] = line.split('\t')
    return id && name && /^[\w.-]+$/.test(id) ? [{ id, name: name.trim() }] : []
  })
}

/** The agy command: the fake agy under the isolated dev harness
 *  (test-support/run.mjs), as Claude's probe runs its fake; agy otherwise. */
export function antigravityCli(): { command: string; prefix: string[] } {
  const developmentCli = devCli()
  if (!developmentCli) return { command: process.platform === 'win32' ? 'agy.cmd' : 'agy', prefix: [] }
  const fixture = fileURLToPath(new URL('../../../test-support/fake-antigravity.mjs', import.meta.url))
  if (!fs.existsSync(fixture)) throw new Error('Antigravity fake CLI unavailable')
  return { command: developmentCli.command, prefix: [fixture] }
}

/** The CLI and the environment of the server's shared agy home. */
export function antigravityProcess(): { command: string; prefix: string[]; env: Record<string, string> } {
  const { home, appDir } = prepareAntigravityHome()
  const cli = antigravityCli()
  const env: Record<string, string> = { ...buildInteractiveEnv(), ...engineDescriptor('antigravity').cli.env }
  // Общий дом сервера: вход один раз на сервер.
  env.HOME = home
  env.USERPROFILE = home
  env.ANTIGRAVITY_APP_DATA_DIR = appDir
  // agy — Go, а не Node: доверенный CA Bridge передаём и под его именем
  // (AGY_CA_CERT из бинарника), как CODEX_CA_CERTIFICATE у Codex.
  if (env.NODE_EXTRA_CA_CERTS && !env.AGY_CA_CERT) env.AGY_CA_CERT = env.NODE_EXTRA_CA_CERTS
  return { ...cli, env }
}

const AGY_COMMAND_LIMIT_MS = 30_000
const AGY_KILL_GRACE_MS = 3_000
let commands: Promise<unknown> = Promise.resolve()

/** One short agy command of the shared home (`models`, `-p /usage`, `-p /model`)
 *  and its stdout. They run one at a time: each starts the 280 MB CLI, and two
 *  agy started in one second write into one log file. Past the limit agy gets
 *  SIGTERM, and SIGKILL if it still has not exited. */
export function runAntigravityCommand(args: string[]): Promise<string> {
  const run = commands.then(
    () =>
      new Promise<string>((resolve, reject) => {
        const cli = antigravityProcess()
        const child = execFile(
          cli.command,
          [...cli.prefix, ...args],
          { env: cli.env, timeout: AGY_COMMAND_LIMIT_MS, windowsHide: true, maxBuffer: 1024 * 1024 },
          (error, stdout) => {
            clearTimeout(kill)
            if (error) reject(error)
            else resolve(String(stdout))
          },
        )
        const kill = setTimeout(() => {
          if (child.exitCode === null && child.signalCode !== 'SIGKILL') child.kill('SIGKILL')
        }, AGY_COMMAND_LIMIT_MS + AGY_KILL_GRACE_MS)
        kill.unref()
      }),
  )
  commands = run.catch(() => {})
  return run
}

const CATALOG_TTL_MS = 10 * 60_000
/** A failed read (signed out, no network) is not retried for this long: a
 *  polling dashboard must not start the 280 MB CLI on every request. */
const FAILURE_TTL_MS = 30_000
let catalog: { at: number; models: AgyModel[] } | undefined
let failedAt = 0
let loading: Promise<AgyModel[]> | undefined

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
export function loadAntigravityModels(fresh = false): Promise<AgyModel[]> {
  const cached = fresh ? null : cachedAntigravityModels()
  if (cached) return Promise.resolve(cached)
  if (!fresh && !loading && Date.now() - failedAt < FAILURE_TTL_MS)
    return Promise.reject(new Error('Antigravity model list is unavailable'))
  loading ??= runAntigravityCommand(['models'])
    .then(parseAgyModels, () => [])
    .then((models) => {
      if (!models.length) {
        failedAt = Date.now()
        throw new Error('Antigravity model list is unavailable')
      }
      failedAt = 0
      catalog = { at: Date.now(), models }
      return models
    })
    .finally(() => (loading = undefined))
  return loading
}

export function resetAntigravityModelsForTests(): void {
  catalog = undefined
  failedAt = 0
  loading = undefined
}
