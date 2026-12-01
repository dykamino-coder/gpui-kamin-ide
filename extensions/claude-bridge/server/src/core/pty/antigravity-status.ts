// The model agy runs when Bridge names none, as the engine card shows it.
// agy pipes StatusLineData (`model` — {id, display_name}) to the status
// command, which relays it as the Status hook. The account's quota comes from
// agy's own `/usage` (antigravity-usage.ts), not from status lines.
import fs from 'node:fs'
import path from 'node:path'

let defaultModel: string | undefined

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** A status line of a session; `modelNamed`: Bridge passed `--model` to it. */
export function observeAntigravityStatus(payload: Record<string, unknown>, modelNamed: boolean): void {
  const model = record(payload.model) ? payload.model.id : undefined
  if (!modelNamed && typeof model === 'string' && /^[\w.-]{1,120}$/.test(model)) defaultModel = model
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
  defaultModel = undefined
}
