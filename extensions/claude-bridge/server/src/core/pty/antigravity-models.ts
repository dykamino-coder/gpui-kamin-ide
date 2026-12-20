// Antigravity models and reasoning effort. agy names an effort variant of a
// model family in the model id itself (`<family>-<level>`, the list of
// `agy models`), and its `--effort` only selects such a variant: the two flags
// conflict when they disagree (agy 1.5.20). Bridge therefore passes only
// `--model <variant>`, and the chat's effort is the level of its model id.
import type { AgyModel } from './antigravity-catalog'
import type { EngineModel } from './engine-driver'

export const AGY_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const

/** The family and level of a model id; null: a model without effort variants. */
export function agyEffortOf(model: string): { family: string; level: string } | null {
  const match = /^(.+)-(low|medium|high|xhigh|max)$/.exec(model)
  return match ? { family: match[1]!, level: match[2]! } : null
}

/** The variant of `model`'s family at `level`; `model` is a variant or the
 *  family id itself. null: the list has none. */
export function agyVariant(models: readonly AgyModel[], model: string, level: string): string | null {
  const id = `${agyEffortOf(model)?.family ?? model}-${level}`
  return models.some((m) => m.id === id) ? id : null
}

/** The selector list: one entry per model family, its effort variants as
 *  levels (`agy models` names a variant `<Family> (<Level>)`). The entry's
 *  model is the default model when it is of the family, else its medium (or
 *  first) variant. */
export function agyModelEntries(models: readonly AgyModel[], defaultModel: string | undefined): EngineModel[] {
  const families = new Map<string, { name: string; variants: Map<string, string> }>()
  for (const m of models) {
    const effort = agyEffortOf(m.id)
    const family = effort?.family ?? m.id
    const entry = families.get(family) ?? { name: m.name.replace(/\s*\([^()]*\)\s*$/, ''), variants: new Map() }
    if (!effort) entry.name = m.name
    entry.variants.set(effort?.level ?? '', m.id)
    families.set(family, entry)
  }
  return [...families].map(([family, { name, variants }]) => {
    const levels = AGY_EFFORTS.filter((level) => variants.has(level))
    const own = defaultModel && [...variants.values()].includes(defaultModel) ? defaultModel : undefined
    const model = own ?? variants.get('') ?? variants.get('medium') ?? variants.get(levels[0] ?? '') ?? family
    return {
      id: family,
      model,
      displayName: name,
      description: '',
      isDefault: !!own,
      defaultReasoningEffort: agyEffortOf(model)?.level ?? null,
      reasoningEfforts: [...levels],
      // Every level is a variant id; a family without variants has none.
      efforts: Object.fromEntries(levels.map((level) => [level, variants.get(level)!])),
    }
  })
}
