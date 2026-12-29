// Why the program ends, for the extensions it stops: `closed` by the person, or
// restarted for an `update`. Undefined while it runs, when an extension is only
// reloaded or switched off, and when the program did not say.
export type ExitReason = "closed" | "update"

let reason: ExitReason | undefined

export function noteExit(value: unknown): void {
  if (value === "closed" || value === "update") reason = value
}

export const exitReason = (): ExitReason | undefined => reason
