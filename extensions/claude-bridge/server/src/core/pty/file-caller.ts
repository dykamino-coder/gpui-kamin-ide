import type { PtySession } from '../types/pty'

// Keep the attribution outside model input. Pending calls retain the same
// argument object across reconnects; a rewritten virtual Read has no grant.
const owners = new WeakMap<object, string>()

export function nameFileCaller(session: PtySession, input: object, caller?: string) {
  if (caller) owners.set(input, JSON.stringify([session.id, session.cliConversationId, session.engine, caller]))
}

export const fileCaller = (input: object) => owners.get(input)
