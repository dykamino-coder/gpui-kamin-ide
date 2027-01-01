import { signal } from '@preact/signals'
import { isAgentEngine, type AgentEngine, type CodexModelInfo } from '@kamin/bridge-contracts/types'
import { isRecord } from '@kamin/bridge-contracts/is-record'

// The names of models are their engine's: its list (engine:models). The last
// list each engine reported is kept — through a read that fails, and across a
// restart in the host's settings (layout `engineModelNames`) — so a chat that
// is not connected yet, a reopened one, and the switch dividers of its history
// name models as the engine does, never by an internal id. Only what names a
// model is kept, not what the selector offers.
export type NamedModel = Pick<CodexModelInfo, 'id' | 'model' | 'displayName' | 'efforts'>
export type ModelNames = Partial<Record<AgentEngine, readonly NamedModel[]>>

function namedModels(list: unknown): NamedModel[] {
  if (!Array.isArray(list)) return []
  return list.flatMap((m) => {
    if (!m || typeof m !== 'object') return []
    const { id, model, displayName, efforts } = m as Record<string, unknown>
    if (typeof id !== 'string' || typeof model !== 'string' || !model || typeof displayName !== 'string' || !displayName)
      return []
    const variants = isRecord(efforts)
      ? Object.fromEntries(Object.entries(efforts).filter((e): e is [string, string] => typeof e[1] === 'string'))
      : undefined
    return [{ id, model, displayName, ...(variants ? { efforts: variants } : {}) }]
  })
}

// A narrower account catalog must not erase old chat labels. Retain at most
// 64 missing families per engine, newest first, outside the live picker.
export function withPastNames(current: readonly NamedModel[], past: readonly NamedModel[] = []): readonly NamedModel[] {
  if (!past.length) return current
  if (!current.length) return past
  const known = new Set(current.flatMap(m => [m.id, m.model, ...Object.values(m.efforts ?? {})]))
  const missing: NamedModel[] = []
  for (const row of past) {
    const ids = [row.id, row.model, ...Object.values(row.efforts ?? {})]
    if (!known.has(row.id) && !known.has(row.model)) {
      missing.push(row)
      for (const id of ids) known.add(id)
    } else {
      // A family can stay while its variant IDs change. Keep only the labels
      // absent from the live catalog, so a reassigned ID always wins.
      for (const id of ids) {
        if (!id || known.has(id)) continue
        missing.push({ id, model: id, displayName: row.displayName })
        known.add(id)
        if (missing.length === 64) break
      }
    }
    if (missing.length === 64) break
  }
  return missing.length ? [...current, ...missing] : current
}

/** Display labels only, never a source of selectable models. */
export const lastModelNames = signal<ModelNames>({})

let saveModelNames: ((names: ModelNames) => void) | null = null

/** At start-up: the names the host kept, and where to keep new ones. A list
 *  that arrived before them is newer and stays. */
export function keepModelNames(saved: unknown, save: (names: ModelNames) => void): void {
  saveModelNames = save
  const restored: ModelNames = {}
  if (saved && typeof saved === 'object') {
    for (const [engine, list] of Object.entries(saved)) {
      const named = isAgentEngine(engine) ? namedModels(list) : []
      if (named.length) restored[engine as AgentEngine] = named
    }
  }
  const early = lastModelNames.peek()
  let changed = false
  for (const id of Object.keys(early) as AgentEngine[]) {
    const merged = withPastNames(early[id] ?? [], restored[id])
    if (!sameNames(merged, restored[id])) changed = true
    restored[id] = merged
  }
  lastModelNames.value = restored
  if (changed) persistNames()
}

function sameNames(a: readonly NamedModel[] | undefined, b: readonly NamedModel[] | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

function persistNames(): void {
  try { saveModelNames?.(lastModelNames.peek()) } catch { /* the in-memory names still serve */ }
}

export function rememberModelNames(engine: AgentEngine, models: readonly CodexModelInfo[]): void {
  const fresh = namedModels(models)
  if (!fresh.length) return
  const previous = lastModelNames.peek()[engine]
  const named = withPastNames(fresh, previous)
  if (sameNames(named, previous)) return
  lastModelNames.value = { ...lastModelNames.peek(), [engine]: named }
  persistNames()
}
