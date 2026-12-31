// A chat that is open loses hooks when a person removes a plugin or a hook. What is
// left was in force all along, so a call under way goes on under it; anything added,
// changed or moved is another policy, and a call waits for that one.
import { hookBlockedReason, type selectEngineHooks } from './hook-capabilities'
import { getHook } from './registry'
import type { RegisteredHook } from './types'

/** The hooks to take away when `next` is what is registered without some of it; undefined: it is not. */
export function onlyRemoved(
  registered: readonly RegisteredHook[],
  next: readonly unknown[][],
): ReadonlySet<RegisteredHook> | undefined {
  const left = next.map((declaration) => JSON.stringify(declaration))
  let at = 0
  const gone = registered.filter((hook) => {
    if (JSON.stringify(declarationOf(hook)) !== left[at]) return true
    at++
    return false
  })
  return at === left.length ? new Set(gone) : undefined
}

export const declarationOf = ({ event, matcher, handler, source, blockedReason }: RegisteredHook): unknown[] => [
  event,
  matcher,
  handler,
  source,
  blockedReason,
]

/** The same of what an engine selected and has yet to register. */
export const declarationsOf = ({ hooks, sourceByMatcher }: ReturnType<typeof selectEngineHooks>): unknown[][] =>
  Object.entries(hooks).flatMap(([event, groups]) =>
    (groups ?? []).flatMap((group) =>
      group.hooks.map((handler) => [
        event,
        group.matcher,
        handler,
        sourceByMatcher.get(group),
        hookBlockedReason(handler),
      ]),
    ),
  )

/** Taken away since a call listed its hooks. */
export const takenAway = (hook: RegisteredHook): boolean => getHook(hook.sessionId, hook.id) !== hook
