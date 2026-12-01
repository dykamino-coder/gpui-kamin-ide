// What agy's status line tells Bridge about the server's shared account: its
// quota buckets and the model agy runs when Bridge names none. agy pipes
// StatusLineData (agy 1.5.20: `quota` — bucket name → {remaining_fraction,
// remaining_amount, reset_time, reset_in_seconds, disabled}; `model` — {id,
// display_name}) to the status command, which relays it as the Status hook.
import fs from 'node:fs'
import path from 'node:path'
import type { EngineCardDetails } from '../../shared/dashboard-engines'

let quota: [string, number][] | undefined
let defaultModel: string | undefined

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A status line of a session; `modelNamed`: Bridge passed `--model` to it. */
export function observeAntigravityStatus(payload: Record<string, unknown>, modelNamed: boolean): void {
  if (record(payload.quota)) {
    // A disabled bucket, or one counted only in amounts, has no share to show.
    quota = Object.entries(payload.quota).flatMap(([name, value]): [string, number][] =>
      record(value) && value.disabled !== true && typeof value.remaining_fraction === 'number'
        ? [[name.slice(0, 80), Math.min(1, Math.max(0, value.remaining_fraction))]]
        : [],
    )
  }
  const model = record(payload.model) ? payload.model.id : undefined
  if (!modelNamed && typeof model === 'string' && /^[\w.-]{1,120}$/.test(model)) defaultModel = model
}

/** `gemini_weekly` → `Gemini weekly`: the CLI's bucket name, readable. */
function bucketLabel(name: string): string {
  const words = name.replace(/[_-]+/g, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The last reported buckets, as every engine card shows quotas. */
export function antigravityQuotas(): EngineCardDetails['quotas'] {
  return quota?.map(([name, fraction]) => ({
    label: bucketLabel(name),
    remaining: Math.round(fraction * 100),
    limit: 100,
    unit: '%',
  }))
}

/** The model agy starts without `--model`: the one saved in its settings
 *  (`model` of settings.json, set by agy's `/model`), else the one its status
 *  line reported for such a session. */
export function antigravityDefaultModel(appDir: string): string | undefined {
  try {
    const saved: unknown = JSON.parse(fs.readFileSync(path.join(appDir, 'settings.json'), 'utf8'))
    if (record(saved) && typeof saved.model === 'string' && saved.model) return saved.model.slice(0, 120)
  } catch {
    // No settings yet: the observed default, if any.
  }
  return defaultModel
}

export function resetAntigravityStatusForTests(): void {
  quota = undefined
  defaultModel = undefined
}
