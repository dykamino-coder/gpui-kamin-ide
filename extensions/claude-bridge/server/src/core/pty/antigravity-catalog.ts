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

/** The CLI and the environment of the server's shared agy home. */
export function antigravityProcess(): { command: string; prefix: string[]; env: Record<string, string> } {
  const { home, appDir } = prepareAntigravityHome()
  const developmentCli = devCli()
  const fixture = fileURLToPath(new URL('../../../test-support/fake-antigravity.mjs', import.meta.url))
  if (developmentCli && !fs.existsSync(fixture)) throw new Error('Antigravity fake CLI unavailable')
  const env: Record<string, string> = { ...buildInteractiveEnv(), ...engineDescriptor('antigravity').cli.env }
  // Общий дом сервера: вход один раз на сервер.
  env.HOME = home
  env.USERPROFILE = home
  env.ANTIGRAVITY_APP_DATA_DIR = appDir
  // agy — Go, а не Node: доверенный CA Bridge передаём и под его именем
  // (AGY_CA_CERT из бинарника), как CODEX_CA_CERTIFICATE у Codex.
  if (env.NODE_EXTRA_CA_CERTS && !env.AGY_CA_CERT) env.AGY_CA_CERT = env.NODE_EXTRA_CA_CERTS
  return {
    command: developmentCli?.command ?? (process.platform === 'win32' ? 'agy.cmd' : 'agy'),
    prefix: developmentCli ? [fixture] : [],
    env,
  }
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
  loading ??= new Promise<AgyModel[]>((resolve, reject) => {
    const cli = antigravityProcess()
    execFile(
      cli.command,
      [...cli.prefix, 'models'],
      { env: cli.env, timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const models = parseAgyModels(String(stdout))
        if (error || !models.length) {
          failedAt = Date.now()
          reject(new Error('Antigravity model list is unavailable'))
          return
        }
        failedAt = 0
        catalog = { at: Date.now(), models }
        resolve(models)
      },
    )
  }).finally(() => (loading = undefined))
  return loading
}

export function resetAntigravityModelsForTests(): void {
  catalog = undefined
  failedAt = 0
  loading = undefined
}
