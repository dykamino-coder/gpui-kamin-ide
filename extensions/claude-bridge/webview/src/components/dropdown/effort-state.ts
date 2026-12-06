import { signal } from '@preact/signals'
import type { AgentEngineInfo, CodexModelInfo } from '../../../shared/types'
import { currentEffort } from '../../signals/ui'
import { engineInfo } from '../../signals/agent'

// The CLI's `--effort` scale (`claude --help`: low, medium, high, xhigh, max).
// Values flow to `--effort <value>` + CLAUDE_CODE_EFFORT_LEVEL, so they must match the CLI.
export const EFFORT_OPTIONS = [
  { value: 'low', icon: 'fa-bolt', name: 'Low', description: 'Quick responses, less reasoning' },
  { value: 'medium', icon: 'fa-gauge', name: 'Medium', description: 'Moderate thinking depth' },
  { value: 'high', icon: 'fa-lightbulb', name: 'High', description: 'Deep reasoning, thorough analysis' },
  { value: 'xhigh', icon: 'fa-fire', name: 'Extra high', description: 'Extended reasoning for hard problems' },
  {
    value: 'max',
    icon: 'fa-brain',
    name: 'Max',
    description: 'Maximum reasoning depth — uses significantly more of your limit',
  },
] as const

/** Shown when an engine picks its own reasoning level and no variant/default is known. */
export const AUTO_EFFORT: EffortOption = {
  value: 'auto',
  icon: 'fa-circle-half-stroke',
  name: 'Auto',
  description: 'The engine picks the reasoning level automatically',
}

export interface EffortOption {
  value: string
  icon: string
  name: string
  description: string
  recommended?: boolean
}

export function levelOption(value: string): EffortOption {
  return (
    EFFORT_OPTIONS.find((option) => option.value === value) ?? {
      value,
      icon: 'fa-brain',
      name: value[0]!.toUpperCase() + value.slice(1),
      description: 'Model-supported reasoning effort',
    }
  )
}

/** The levels an engine reports for a model (standard ones except Max when it reports none). */
export function reportedEffortOptions(levels: readonly string[] | undefined): readonly EffortOption[] {
  if (!levels?.length) return EFFORT_OPTIONS.filter((option) => option.value !== 'max')
  return [...new Set(levels)].filter((value) => /^[a-z0-9_-]{1,32}$/.test(value)).map(levelOption)
}

/** Extract the effort level encoded by a model variant id (e.g. Antigravity `...-high`). */
export function variantEffortOf(
  modelId: string | null | undefined,
  entry: Pick<CodexModelInfo, 'efforts'> | undefined,
): string | undefined {
  if (!modelId || !entry?.efforts) return undefined
  return Object.entries(entry.efforts).find(([, variant]) => variant === modelId)?.[0]
}

/** The real effort level the next turn runs with (never "Default").
 *  Engines with `reportsEffort` resolve: reported tab effort → model variant level →
 *  catalog defaultReasoningEffort → Auto. Non-reporting engines (Claude) use the tab's
 *  picked effort, falling back to High (`--effort high`). */
export function effortShown(
  tab: { engine?: string | null; effort?: string | null; model?: string | null } | undefined,
  lastPicked: string | null | undefined,
  entry?: Pick<CodexModelInfo, 'efforts' | 'defaultReasoningEffort'>,
): EffortOption {
  const own = engineInfo(tab?.engine).reportsEffort
  if (own) {
    const level = tab?.effort || variantEffortOf(tab?.model, entry) || entry?.defaultReasoningEffort
    return level ? levelOption(level) : AUTO_EFFORT
  }
  const effort = tab?.effort ?? lastPicked ?? entry?.defaultReasoningEffort
  return EFFORT_OPTIONS.find((o) => o.value === effort) ?? EFFORT_OPTIONS[2]
}

/** Options for the Effort submenu, including Auto when active and Recommended badge on catalog default. */
export function effortMenuOptions(
  entry: Pick<CodexModelInfo, 'efforts' | 'reasoningEfforts' | 'defaultReasoningEffort'> | undefined,
  info: Pick<AgentEngineInfo, 'reportsEffort'>,
  current: EffortOption,
): readonly EffortOption[] {
  const base = entry?.efforts
    ? entry.reasoningEfforts.map(levelOption)
    : entry || info.reportsEffort
      ? reportedEffortOptions(entry?.reasoningEfforts)
      : EFFORT_OPTIONS
  const withAuto = current.value === 'auto' && !base.some((o) => o.value === 'auto') ? [AUTO_EFFORT, ...base] : base
  return withAuto.map((opt) => (entry?.defaultReasoningEffort === opt.value ? { ...opt, recommended: true } : opt))
}

/** The level last picked in each tab for an engine that does not report its own. */
export const pickedEffortByTab = signal<ReadonlyMap<string, string>>(new Map())

/** What a tab without a reported level shows: its own pick, never another tab's. */
export function pickedEffortFor(tabId: string | null): string | undefined {
  return tabId ? pickedEffortByTab.value.get(tabId) : currentEffort.value
}
