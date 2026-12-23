import { storage } from '@bridge/storage'
import { signal } from '@preact/signals'
import { activeTabId } from './tabs'

/** How a turn's intermediate steps show: one folded row (default) or every
 *  row as before. A layout preference, read and written through
 *  the host's getLayout/setLayout (our KaminIDE and browser
 *  hosts, or an embedder's host) with webview storage as the fallback.
 *  Setting it is also "expand all"/"collapse all": it clears per-turn choices. */
export type TurnStepsMode = 'folded' | 'expanded'

export const TURN_STEPS_KEY = 'turn-steps'

export interface TurnStepsLayoutBridge {
  setLayout?: (patch: { turnSteps?: TurnStepsMode }) => void
}

const valid = (value: unknown): value is TurnStepsMode => value === 'folded' || value === 'expanded'

export function readStoredTurnSteps(): TurnStepsMode {
  try {
    const stored = storage.getItem(TURN_STEPS_KEY)
    return valid(stored) ? stored : 'folded'
  } catch {
    return 'folded'
  }
}

/** Show system events inline without expanding tool calls. Reset on page reload. */
export const showSystemLines = signal(false)

export const turnStepsMode = signal<TurnStepsMode>(readStoredTurnSteps())

// Replayed chats in separate tabs can share every transcript UUID.
export function stepChoiceKey(row: string, part?: string): string {
  return JSON.stringify([activeTabId.value, row, part])
}

const MAX_CHOICES = 5000

export function rememberStepChoice(choices: Map<string, boolean>, key: string, open: boolean): void {
  choices.delete(key)
  choices.set(key, open)
  if (choices.size > MAX_CHOICES) choices.delete(choices.keys().next().value!)
}

/** Per-tab choices of this page, by fold key: true = open. */
export const turnStepsOpen = signal<ReadonlyMap<string, boolean>>(new Map())
/** Explicit expand/collapse-all resets nested choices; ordinary replay does not. */
export const turnStepsRevision = signal(0)

let userChose = false

/** Expand or collapse every turn's steps, and remember it as the default. */
export function setTurnStepsMode(mode: TurnStepsMode, bridge?: TurnStepsLayoutBridge): void {
  turnStepsRevision.value++
  userChose = true
  turnStepsMode.value = mode
  turnStepsOpen.value = new Map()
  try {
    storage.setItem(TURN_STEPS_KEY, mode)
  } catch {
    /* noop */
  }
  try {
    bridge?.setLayout?.({ turnSteps: mode })
  } catch {
    /* noop */
  }
}

/** The host's stored value at start, unless the reader already chose. */
export function hydrateTurnSteps(mode: unknown): void {
  if (userChose || !valid(mode)) return
  turnStepsMode.value = mode
  try {
    storage.setItem(TURN_STEPS_KEY, mode)
  } catch {
    /* noop */
  }
}

export function isTurnStepsOpen(key: string): boolean {
  return turnStepsOpen.value.get(stepChoiceKey(key)) ?? turnStepsMode.value === 'expanded'
}

export function toggleTurnSteps(key: string): void {
  const next = new Map(turnStepsOpen.value)
  rememberStepChoice(next, stepChoiceKey(key), !isTurnStepsOpen(key))
  turnStepsOpen.value = next
}

/** Keep the active viewer's fold lookup only while it is mounted. */
let shownFolds: ((uuid: string) => string | undefined) | undefined
export function setShownFolds(find: (uuid: string) => string | undefined): () => void {
  shownFolds = find
  return () => {
    if (shownFolds === find) shownFolds = undefined
  }
}

/** Before any jump to a row: open the fold that holds it. True when one was
 *  opened (the row draws on the next render). */
export function revealEntry(uuid: string): boolean {
  const key = shownFolds?.(uuid)
  if (!key || isTurnStepsOpen(key)) return false
  const next = new Map(turnStepsOpen.value)
  rememberStepChoice(next, stepChoiceKey(key), true)
  turnStepsOpen.value = next
  return true
}

export function resetTurnStepsState(): void {
  turnStepsRevision.value++
  showSystemLines.value = false
  userChose = false
  turnStepsMode.value = readStoredTurnSteps()
  turnStepsOpen.value = new Map()
  shownFolds = undefined
}
