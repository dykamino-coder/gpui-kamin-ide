// Whether this server can run codex at all (the image ships a pinned binary).
import { warnLog } from '../logging'
import { observationTime } from '../engine/observation'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.codex.availability')

export interface CodexAvailability {
  observedAt?: string
  available: boolean
  /** `codex --version` of the binary Bridge launches, e.g. `0.160.1`. */
  version: string | null
  /** Plain-language reason when unavailable. */
  reason: string | null
}

const RETRY_MS = 30_000

/** `codex-cli 0.160.1` → `0.160.1` (the raw first line if it has no version). */
export function parseCodexVersion(output: string): string | null {
  const line = output
    .split(/\r?\n/)
    .find((l) => l.trim() && !l.startsWith('WARNING'))
    ?.trim()
  if (!line) return null
  return /(\d+\.\d+\.\d+(?:[-+.][\w.]+)?)/.exec(line)?.[1] ?? line
}

/** Why codex could not be launched, for the selector, chat and dashboard. */
export function codexUnavailableReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  if (code === 'ENOENT' || /\bENOENT\b/.test(text)) return 'codex is not installed on this Bridge server'
  if (code === 'EACCES' || /\bEACCES\b/.test(text)) return 'codex on this Bridge server is not executable'
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? 'unknown error'
  return `codex does not start on this Bridge server: ${first.slice(0, 200)}`
}

/** Asks for the version once and keeps a good answer; a failure is asked again
 *  after 30 s, so a fixed installation is picked up without a server restart. */
export function availabilityProbe(readVersion: () => Promise<string | null>) {
  let last: { value: Promise<CodexAvailability>; at: number; ok: boolean } | undefined
  const probe = async (): Promise<CodexAvailability> => {
    try {
      return { available: true, version: await readVersion(), reason: null, observedAt: observationTime() }
    } catch (error) {
      const reason = codexUnavailableReason(error)
      warnLog('codex unavailable', { reason })
      return { available: false, version: null, reason, observedAt: observationTime() }
    }
  }
  return (options: { fresh?: boolean } = {}): Promise<CodexAvailability> => {
    if (!options.fresh && last && (last.ok || Date.now() - last.at < RETRY_MS)) return last.value
    const entry = { value: probe(), at: Date.now(), ok: false }
    void entry.value.then((answer) => {
      entry.ok = answer.available
    })
    last = entry
    return entry.value
  }
}

/** codex in this image: the version Bridge launches and the image pin. Never
 *  blocks the status page for long — a slow first probe reports as pending. */
export async function codexStatus(
  runtime: () => { availability(): Promise<CodexAvailability> },
  env: NodeJS.ProcessEnv = process.env,
  waitMs = 3_000,
): Promise<CodexAvailability & { pinned: string | null }> {
  const pinned = env.BRIDGE_CODEX_VERSION || null
  const pending: CodexAvailability = { available: false, version: null, reason: 'checking codex…' }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<CodexAvailability>((resolve) => {
    timer = setTimeout(() => resolve(pending), waitMs)
  })
  try {
    return { ...(await Promise.race([runtime().availability(), timeout])), pinned }
  } finally {
    clearTimeout(timer)
  }
}
