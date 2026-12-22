import type { DashboardEngineId } from './engine-description.js'

interface ModelIdentity {
  model: string
  id: string
  efforts?: Record<string, string>
}

export function entryOf<T extends ModelIdentity>(model: string, models: readonly T[]): T | undefined {
  return (
    models.find((m) => m.model === model || m.id === model) ??
    models.find((m) => !!m.efforts && Object.values(m.efforts).includes(model))
  )
}

// Labels only. These never grant access, select a model or populate the menu.
// Codex 0.177.3 debug models --bundled, including its non-uniform punctuation.
const codex = new Map([
  ['gpt-6.3-astra', 'GPT-6.3-Astra'],
  ['gpt-6.2-astra', 'GPT-6.2-Astra'],
  ['gpt-6.2-sol', 'GPT-6.2-Sol'],
  ['gpt-6.1-sol', 'GPT-6.1-Sol'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra'],
  ['gpt-6-astra', 'GPT-6-Astra'],
  ['gpt-6-sol', 'GPT-6-Sol'],
  ['gpt-6-luna', 'GPT-6-Luna'],
  ['gpt-5.6-sol', 'GPT-5.6-Sol'],
  ['gpt-5.6-terra', 'GPT-5.6-Terra'],
  ['gpt-5.6-luna', 'GPT-5.6-Luna'],
  ['gpt-5.5', 'GPT-5.5'],
  ['gpt-daybreak-blue-latest', 'Daybreak Blue'],
  ['gpt-daybreak-red-latest', 'Daybreak Red'],
  ['codex-auto-review', 'Codex Auto Review'],
])

function geminiLabel(model: string): string | undefined {
  const family = /^gemini-4-(hydrogen|carbon|neon|argon)(?:-(?:low|medium|high|xhigh))?$/.exec(model)?.[1]
  if (family) return 'Gemini 4 ' + family.charAt(0).toUpperCase() + family.slice(1)
}

type ModelLabel = (model: string) => string | undefined
const labels: Record<DashboardEngineId, ModelLabel | undefined> = {
  claude: (model) => model === 'claude-opus-5-5' ? 'Opus 5.5' : model === 'claude-sonnet-5-5' ? 'Sonnet 5.5' : undefined,
  codex: (model) => codex.get(model),
  antigravity: geminiLabel,
}

/** Before the first catalog arrives, only name recognized IDs of this engine. */
export function bundledModelName(engine: string, model: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(labels, engine)) return labels[engine as DashboardEngineId]?.(model)
}

interface HistoryRow {
  type?: string
  subtype?: string
  engine?: string
  model?: unknown
  message?: { model?: unknown }
}

/** Renderer rows are ordered. The host may append older pages, but live
 * rows without a file position always follow paged rows in arrival order. */
export function historyModel<T extends HistoryRow>(
  entries: readonly T[] | undefined,
  engine: string,
  position?: (row: T) => number | undefined,
): string | undefined {
  if (!entries) return undefined
  let newest = -Infinity
  let result: string | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (!entry) continue
    const switched = entry.type === 'system' && entry.subtype === 'engine_switch'
    if (!switched && entry.type !== 'assistant') continue
    const rank = position?.(entry)
    if (rank !== undefined && rank <= newest) continue
    const foreign = entry.engine && entry.engine !== engine
    const model = switched ? entry.model : (entry.message?.model ?? entry.model)
    const valid = typeof model === 'string' && model && model !== '<synthetic>'
    if (!foreign && !switched && !valid) continue
    result = !foreign && valid ? model : undefined
    if (rank === undefined) break
    newest = rank
  }
  return result
}
