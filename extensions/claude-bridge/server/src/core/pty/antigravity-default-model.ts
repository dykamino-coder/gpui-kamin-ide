// agy's own default model — the model a chat's agy runs when Bridge named
// none. One source for the chat that learns its model and for the engine
// card's "Default model": `agy --output-format json -p /model` (agy 1.5.21:
// command.data {id, label, effort, is_default}; a command, not a model turn,
// read in the server's shared home like `agy models`). A status line that
// names a model (StatusLineData.model {id, display_name, effort}; agy 1.5.21
// reports `model: null` before a turn) refreshes the same value.
import { execFile } from 'node:child_process'
import { antigravityProcess, type AgyModel } from './antigravity-catalog'

const TTL_MS = 5 * 60_000
const FAILURE_TTL_MS = 30_000
let known: { id: string; at: number } | undefined
let failedAt = 0
let loading: Promise<string> | undefined

const modelId = (v: unknown): v is string => typeof v === 'string' && /^[\w.-]{1,120}$/.test(v)

/** The model id the status line names, when it is one of `agy models`;
 *  undefined otherwise. */
export function statusLineModel(info: unknown, models: readonly AgyModel[] | null | undefined): string | undefined {
  if (!info || typeof info !== 'object' || Array.isArray(info)) return undefined
  const id = (info as { id?: unknown }).id
  if (!modelId(id) || !models?.some((m) => m.id === id)) return undefined
  return id
}

/** `agy --output-format json -p /model` stdout → the model id, or undefined. */
export function parseAgyModelCommand(stdout: string): string | undefined {
  try {
    const result = JSON.parse(stdout) as { status?: unknown; command?: { name?: unknown; data?: { id?: unknown } } }
    if (result.status !== 'SUCCESS' || result.command?.name !== 'model') return undefined
    const id = result.command.data?.id
    return modelId(id) ? id : undefined
  } catch {
    return undefined
  }
}

/** Records the default model agy reported (its /model command, or the status
 *  line of a chat Bridge started without a model or effort of its own). */
export function observeAntigravityDefaultModel(id: string, now = Date.now()): void {
  known = { id, at: now }
}

/** The last default model known, without reading agy. */
export function antigravityDefaultModel(): { id: string; at: number } | undefined {
  return known
}

/** agy's default model; one read at a time, kept 5 minutes (a failure 30 s). */
export function loadAntigravityDefaultModel(fresh = false): Promise<string> {
  if (!fresh && known && Date.now() - known.at < TTL_MS) return Promise.resolve(known.id)
  if (!fresh && Date.now() - failedAt < FAILURE_TTL_MS)
    return Promise.reject(new Error('Antigravity default model is unavailable'))
  loading ??= new Promise<string>((resolve, reject) => {
    const cli = antigravityProcess()
    execFile(
      cli.command,
      [...cli.prefix, '--output-format', 'json', '-p', '/model'],
      { env: cli.env, timeout: 30_000, windowsHide: true, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        const id = error ? undefined : parseAgyModelCommand(String(stdout))
        if (!id) {
          failedAt = Date.now()
          reject(new Error('Antigravity default model is unavailable'))
          return
        }
        observeAntigravityDefaultModel(id)
        resolve(id)
      },
    )
  }).finally(() => (loading = undefined))
  return loading
}

export function resetAntigravityDefaultModelForTests(): void {
  known = undefined
  failedAt = 0
  loading = undefined
}
