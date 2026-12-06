import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { Dropdown } from './Dropdown'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import { signal } from '@preact/signals'
import { currentEffort } from '../../signals/ui'
import { engineCatalogs, engineInfo } from '../../signals/agent'
import { entryOf, modelsOf } from '../../lib/model-options'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId, tabs } from '../../signals/tabs'

// The CLI's `--effort` scale, verbatim (`claude --help`: low, medium, high,
// xhigh, max). Values flow to `--effort <value>` + CLAUDE_CODE_EFFORT_LEVEL, so
// they MUST match the CLI exactly — an unknown value aborts session start.
// NB: `ultracode` is NOT an effort level (it's xhigh + workflows, toggled
// separately), so it is deliberately absent here.
const EFFORT_OPTIONS = [
  { value: 'low', icon: 'fa-bolt', name: 'Low', description: 'Quick responses, less reasoning' },
  { value: 'medium', icon: 'fa-gauge', name: 'Medium', description: 'Moderate thinking depth' },
  { value: 'high', icon: 'fa-lightbulb', name: 'High', description: 'Deep reasoning, thorough analysis' },
  { value: 'xhigh', icon: 'fa-fire', name: 'Extra high', description: 'Extended reasoning for hard problems' },
  { value: 'max', icon: 'fa-brain', name: 'Max', description: 'Maximum reasoning depth' },
] as const

/** Shown when a chat of an engine that reports its level has not reported one
 *  and its list names no default for the model: turns go without effort and
 *  the engine picks its own. */
const ENGINE_DEFAULT = {
  value: 'default',
  icon: 'fa-circle-half-stroke',
  name: 'Default',
  description: "The engine's own level",
} as const

interface EffortOption {
  value: string
  icon: string
  name: string
  description: string
}

function levelOption(value: string): EffortOption {
  return (
    EFFORT_OPTIONS.find((option) => option.value === value) ?? {
      value,
      icon: 'fa-brain',
      name: value[0]!.toUpperCase() + value.slice(1),
      description: 'Model-supported reasoning effort',
    }
  )
}

/** The levels an engine reports for a model (the standard ones but Max when it
 *  reports none), each a known level's look or a plain one. */
export function reportedEffortOptions(levels: readonly string[] | undefined): readonly EffortOption[] {
  if (!levels?.length) return EFFORT_OPTIONS.filter((option) => option.value !== 'max')
  return [...new Set(levels)].filter((value) => /^[a-z0-9_-]{1,32}$/.test(value)).map(levelOption)
}

/** The level the selector shows for a tab. An engine that reports its level
 *  (registry `reportsEffort`) shows what its chat runs with; until it says, or
 *  when it has none, the selector says Default instead of naming a level the
 *  engine does not run with (REAL-121). An engine that does not report it runs
 *  the user's pick, `--effort high` without one (server session-env.ts). */
export function effortShown(
  tab: { engine?: string | null; effort?: string | null } | undefined,
  lastPicked: string | null | undefined,
): EffortOption {
  const own = engineInfo(tab?.engine).reportsEffort
  const effort = own ? tab?.effort : (tab?.effort ?? lastPicked)
  if (own) return effort ? levelOption(effort) : ENGINE_DEFAULT
  return EFFORT_OPTIONS.find((o) => o.value === effort) ?? EFFORT_OPTIONS[2]
}

/** The level last picked IN EACH TAB for an engine that does not report its
 *  own. One global "last picked" showed tab A's pick on tab B after a switch. */
export const pickedEffortByTab = signal<ReadonlyMap<string, string>>(new Map())

/** What a tab without a reported level shows: its own pick, never another tab's. */
export function pickedEffortFor(tabId: string | null): string | undefined {
  return tabId ? pickedEffortByTab.value.get(tabId) : currentEffort.value
}

export function EffortDropdown(): JSX.Element {
  const [open, setOpen] = useState(false)
  const bridge = useBridge()
  const tabId = activeTabId.value
  const activeTab = tabId ? tabs.value.find((t) => t.id === tabId) : undefined
  const current = effortShown(activeTab, pickedEffortFor(tabId))
  const effort = current.value
  const info = engineInfo(activeTab?.engine)
  // The levels of the chat's model as its engine lists them (for a family whose
  // levels are variants, those variants); an engine that reports none for a
  // listed model offers the standard ones.
  const models = modelsOf(info.id, engineCatalogs.value[info.id]?.models)
  const entry = activeTab?.model ? entryOf(activeTab.model, models) : models.find((m) => m.isDefault)
  // `efforts` (even empty): the levels are the entry's own variants, exactly.
  const options = entry?.efforts
    ? entry.reasoningEfforts.map(levelOption)
    : entry || info.reportsEffort
      ? reportedEffortOptions(entry?.reasoningEfforts)
      : EFFORT_OPTIONS

  function handleSelect(value: string): void {
    if (!info.reportsEffort) {
      if (tabId) pickedEffortByTab.value = new Map(pickedEffortByTab.value).set(tabId, value)
      else currentEffort.value = value
    }
    setOpen(false)
    if (!tabId) return
    if (value === 'default') return
    bridge.changeEffort(tabId, value)
  }

  return (
    <Dropdown
      open={open}
      onToggle={() => setOpen((v) => !v)}
      align="left"
      trigger={<DropdownTrigger icon={current.icon} label={current.name} open={open} />}
    >
      {options.map((opt) => (
        <DropdownOption
          key={opt.value}
          icon={opt.icon}
          name={opt.name}
          description={opt.description}
          selected={effort === opt.value}
          onClick={() => handleSelect(opt.value)}
        />
      ))}
    </Dropdown>
  )
}
