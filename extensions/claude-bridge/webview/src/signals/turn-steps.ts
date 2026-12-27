import { storage } from '@bridge/storage'
import type { LayoutState } from '@kamin/bridge-contracts/types'
import { signal } from '@preact/signals'
import { activeReadingKey, readingKey, storageOwner, type Owners } from './reading-key'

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
  const owner = activeReadingKey.value
  return JSON.stringify([owner && storageOwner(owner), row, part])
}

const MAX_CHOICES = 5000

let writeChoice: ((layout: LayoutState) => void) | undefined

export function bindStepChoices(write?: typeof writeChoice): void {
  writeChoice = write
}

export function restoreSteps(saved: NonNullable<LayoutState['reading']>['steps'], owners?: Owners): void {
  if (!saved?.length) return
  const choices = new Map<string, boolean>()
  for (const [key, open] of saved) {
    try {
      const [tab, row, part] = JSON.parse(key)
      choices.set(JSON.stringify([storageOwner(readingKey(tab, owners)), row, part]), open)
    } catch { /* Ignore an invalid stored key. */ }
  }
  turnStepsOpen.value = new Map([...choices, ...turnStepsOpen.peek()].slice(-MAX_CHOICES))
}

export function rememberStepChoice(key: string, open: boolean): void {
  const choices = new Map(turnStepsOpen.peek())
  choices.delete(key)
  choices.set(key, open)
  if (choices.size > MAX_CHOICES) choices.delete(choices.keys().next().value!)
  turnStepsOpen.value = choices
  writeChoice?.({ reading: { steps: [[key, open]] } })
}

/** Per-tab choices of this page, by fold key: true = open. */
export const turnStepsOpen = signal<ReadonlyMap<string, boolean>>(new Map())

// A reset invalidates reads already in flight. A later read can contain
// new choices another window made after the reset.
export let stepReset = 0

/** Expand or collapse every turn's steps, and remember it as the default. */
export function setTurnStepsMode(mode: TurnStepsMode, bridge?: TurnStepsLayoutBridge): void {
  stepReset++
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

/** The host's stored value at start. */
export function hydrateTurnSteps(mode: unknown): void {
  if (!valid(mode)) return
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
  rememberStepChoice(stepChoiceKey(key), !isTurnStepsOpen(key))
}
