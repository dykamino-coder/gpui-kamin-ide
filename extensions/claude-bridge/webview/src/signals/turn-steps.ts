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

// The folds changed on this page, by their order: a reply of the host does not know those
// made after it was asked. A reset clears them all, so it makes every earlier reply void.
let changes = 0
let lastReset = 0
const changed = new Map<string, number>()
export const stepMark = (): number => changes

const ownerOf = (key: string): string => JSON.parse(key)[0]

/** The host's choices take the place of this page's for the same chats: another window can have
 *  changed or cleared them. Only what was changed here after the read had started stays. */
export function restoreSteps(saved: NonNullable<LayoutState['reading']>['steps'] = [], owners: Owners = [], since = changes): void {
  if (since < lastReset) return
  const choices = new Map<string, boolean>()
  const told = new Set(owners.map(t => storageOwner(readingKey(t.id, owners))))
  for (const [key, open] of saved) {
    try {
      const [tab, row, part] = JSON.parse(key)
      choices.set(JSON.stringify([storageOwner(readingKey(tab, owners)), row, part]), open)
    } catch { /* Ignore an invalid stored key. */ }
  }
  const local = [...turnStepsOpen.peek()].filter(([key]) => !told.has(ownerOf(key)) || (changed.get(key) ?? 0) > since)
  if (saved.length || local.length < turnStepsOpen.peek().size)
    turnStepsOpen.value = new Map([...choices, ...local].slice(-MAX_CHOICES))
}

/** The chat of a tab got its conversation id: its choices are the chat's from now on, on the host too. */
export function nameSteps(tab: string, chat: string): void {
  const from = storageOwner(tab)
  const moved: [string, boolean][] = []
  const choices = [...turnStepsOpen.peek()].map(([key, open]): [string, boolean] => {
    const [owner, ...step] = JSON.parse(key)
    if (owner !== from) return [key, open]
    const named = JSON.stringify([chat, ...step])
    changed.delete(key)
    changed.set(named, ++changes)
    moved.push([named, open])
    return [named, open]
  })
  if (!moved.length) return
  turnStepsOpen.value = new Map(choices)
  writeChoice?.({ reading: { steps: moved } })
}

/** The tabs these chats were read in are closed. */
export function endSteps(owners: readonly string[]): void {
  const ended = new Set(owners.map(storageOwner))
  const left = [...turnStepsOpen.peek()].filter(([key]) => !ended.has(ownerOf(key)))
  if (left.length === turnStepsOpen.peek().size) return
  turnStepsOpen.value = new Map(left)
  for (const key of changed.keys()) if (ended.has(ownerOf(key))) changed.delete(key)
}

export function rememberStepChoice(key: string, open: boolean): void {
  const choices = new Map(turnStepsOpen.peek())
  choices.delete(key)
  choices.set(key, open)
  changed.set(key, ++changes)
  if (choices.size > MAX_CHOICES) {
    const oldest = choices.keys().next().value!
    choices.delete(oldest)
    changed.delete(oldest)
  }
  turnStepsOpen.value = choices
  writeChoice?.({ reading: { steps: [[key, open]] } })
}

/** Per-tab choices of this page, by fold key: true = open. */
export const turnStepsOpen = signal<ReadonlyMap<string, boolean>>(new Map())

/** Expand or collapse every turn's steps, and remember it as the default. */
export function setTurnStepsMode(mode: TurnStepsMode, bridge?: TurnStepsLayoutBridge): void {
  lastReset = ++changes
  changed.clear()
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

/** The host's stored value at start, unless it was chosen here after the read had started. */
export function hydrateTurnSteps(mode: unknown, since = changes): void {
  if (!valid(mode) || since < lastReset) return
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
