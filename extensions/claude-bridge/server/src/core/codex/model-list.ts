import type { CodexHost } from './codex-host'
import type { ModelCatalog } from './model-catalog'
import { currentModels } from './model-list-filter'
import { catalogCapacity } from '../engine/native-capacity'
import { codexAutoCompactThreshold } from '@kamin/bridge-contracts/auto-compact'

export interface CodexModelOption {
  id: string
  model: string
  displayName: string
  description: string
  isDefault: boolean
  defaultReasoningEffort: string | null
  reasoningEfforts: string[]
  capacity?: import('../engine/native-capacity').NativeCapacity
  /** Where codex compacts a chat of this model (auto-compact.ts). */
  autoCompactAt?: number
}

export interface ModelObservation {
  at: number
  observedAt: string
  list: CodexModelOption[]
}

/** The model's window and compaction point from codex's catalog entry: the
 *  window codex resolves (`context_window`, else `max_context_window`). */
function catalogFacts(entry: Record<string, unknown> | undefined) {
  const window = entry?.context_window ?? entry?.max_context_window
  return {
    capacity: catalogCapacity(entry),
    autoCompactAt: codexAutoCompactThreshold(typeof window === 'number' ? window : null),
  }
}

export async function fetchModelList(host: CodexHost, catalog?: ModelCatalog): Promise<CodexModelOption[]> {
  const out: Array<
    CodexModelOption & { hidden: boolean; upgrade: string | null; upgradeInfo: { model?: string | null } | null }
  > = []
  let cursor: string | null = null
  for (let page = 0; page < 20; page++) {
    const res = (await host.rpc.request('model/list', { cursor, includeHidden: false })) as {
      data: Array<{
        id: string
        model: string
        displayName: string
        description: string
        hidden: boolean
        upgrade?: string | null
        upgradeInfo?: { model?: string | null } | null
        isDefault: boolean
        defaultReasoningEffort?: string | null
        supportedReasoningEfforts?: Array<{ reasoningEffort?: string } | string>
      }>
      nextCursor: string | null
    }
    for (const m of res.data) {
      out.push({
        hidden: m.hidden,
        upgrade: m.upgrade ?? null,
        upgradeInfo: m.upgradeInfo ?? null,
        id: m.id,
        model: m.model,
        displayName: m.displayName,
        description: m.description,
        isDefault: m.isDefault,
        defaultReasoningEffort: m.defaultReasoningEffort ?? null,
        reasoningEfforts: (m.supportedReasoningEfforts ?? [])
          .map((e) => (typeof e === 'string' ? e : e.reasoningEffort))
          .filter((e): e is string => typeof e === 'string'),
        ...catalogFacts(catalog?.models.find((entry) => entry.slug === m.model || entry.slug === m.id)),
      })
    }
    cursor = res.nextCursor
    if (!cursor) break
  }
  // Current generation only (model-list-filter); the selector and model
  // changes all read this list.
  return currentModels(out).map(({ hidden: _hidden, upgrade: _upgrade, upgradeInfo: _info, ...option }) => option)
}
