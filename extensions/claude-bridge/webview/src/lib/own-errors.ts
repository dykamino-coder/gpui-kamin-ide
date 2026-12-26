// A refused request is told to the person once. By default the transport does it
// with a message in the corner (bridge-transport.ts).

/** The same host for a caller that shows the refusal itself, in its form, its
 *  panel or a message of its own: `await ownErrors(bridge).addMarketplace(…)`.
 *  A caller that says nothing asks through `bridge`. */
export function ownErrors<T extends object>(bridge: T): T {
  return (bridge as { ownErrors?: T }).ownErrors ?? bridge
}

export const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
