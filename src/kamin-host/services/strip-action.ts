//! The window has one outstanding strip action. Its next number acknowledges
//! the previous one, so a single receipt in sessions.json suffices.
import type { JsonStore } from "../json-store.js"
import type { Persisted } from "./seed-sessions.js"

const MAX_STRIP_LENGTH = 64
interface Ticket { strip: string; order: number }
export type Receipt = Ticket & { activeSessionId: string | null; activeRevision: number }

export function ticket(value: unknown): value is Ticket {
  if (!value || typeof value !== "object") return false
  const { strip, order } = value as Partial<Ticket>
  return typeof strip === "string" && strip.length > 0 && strip.length <= MAX_STRIP_LENGTH &&
    typeof order === "number" && Number.isSafeInteger(order) && order > 0
}

export function ordered(store: () => JsonStore<Persisted>) {
  return (action: (...params: unknown[]) => unknown) => (...params: unknown[]) => {
    const last = params.at(-1)
    if (!ticket(last)) return action(...params) // older window, extension or library
    const file = store()
    const previous = file.get().stripReceipt
    if (previous?.strip === last.strip && previous.order >= last.order) {
      if (previous.order !== last.order) throw new Error("This chat action has already been superseded.")
      return previous
    }
    // All mutations here are synchronous. The normal store write coalesces
    // the selection, the open rows and this small result into one snapshot.
    action(...params.slice(0, -1))
    const { activeSessionId, activeRevision = 0 } = file.get()
    const stripReceipt = { strip: last.strip, order: last.order, activeSessionId, activeRevision }
    file.set({ stripReceipt }, [])
    return stripReceipt
  }
}
