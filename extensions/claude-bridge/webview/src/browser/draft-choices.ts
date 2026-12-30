// Each browser page owns the typing beside a workspace conflict, and text the host could not save yet. sessionStorage survives a reload without making two pages share B.
// A page of KaminIDE is one of its kind, and the program may give it a new
// browser at any time: there the text stands in localStorage (`keepChoicesIn`).
import { signal } from '@preact/signals'
import type { DraftEvents } from '@kamin/bridge-client/composer'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'

const prefix = 'bridge-draft-choice:' + encodeURIComponent(globalThis.location?.pathname ?? '') + ':'
let store = (): Storage => sessionStorage
export function keepChoicesIn(storage: () => Storage): void { store = storage }
const saved = new Set<string>()
const failures = signal<ReadonlySet<string>>(new Set())

function failed(id: string, value: boolean) {
  if (failures.peek().has(id) === value) return
  const next = new Set(failures.peek())
  if (value) next.add(id)
  else next.delete(id)
  failures.value = next
}

export const hasUnsavedChoice = (): boolean => failures.peek().size > 0

export function choiceWarning(id: string): string {
  return failures.value.has(id) ? 'This page could not save its separate draft. Keep it open or copy your text. ' : ''
}

export const draftChoices: NonNullable<DraftEvents['choices']> = {
  read(id) {
    try {
      const raw = store().getItem(prefix + id)
      if (!raw) return
      const { revision, local, unsaved, over, sent } = JSON.parse(raw)
      const input = draftOf(local)
      if (
        !Number.isSafeInteger(revision) ||
        !input ||
        input.unrestored.length ||
        (over !== undefined && !Number.isSafeInteger(over))
      )
        throw new Error('Invalid draft choice')
      saved.add(id)
      return { revision, local: input.draft, ...(unsaved === true && { unsaved, over, sent: draftOf(sent)?.draft }) }
    } catch {
      failed(id, true)
      return undefined
    }
  },
  write(id, choice) {
    try {
      if (choice) {
        saved.add(id)
        store().setItem(prefix + id, JSON.stringify(choice))
      } else if (saved.has(id)) {
        store().removeItem(prefix + id)
        saved.delete(id)
      } else return
      failed(id, false)
    } catch {
      failed(id, true)
    }
  },
}

/** The host's tab list is authoritative for closure, unlike unmount or pagehide. */
export function retainChoices(keep: ReadonlySet<string>) {
  for (const id of saved) if (!keep.has(id)) draftChoices.write(id, undefined)
  for (const id of failures.peek()) if (!keep.has(id)) failed(id, false)
}
