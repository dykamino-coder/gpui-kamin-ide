import { userConfigSnapshot } from '../pty/user-config-snapshot'
import type { PtySession } from '../types/pty'
import { clientHookOperations } from './client-post-hooks'
import { selectEngineHooks } from './hook-capabilities'
import { listSession, registerSessionHooks, registeredBy, removeSessionHooks, restoreSessionHooks } from './registry'
import { syncedClaudePlugins } from './source-merger'
import type { HookHandler, HookSource, RegisteredHook } from './types'

const events = ['PostToolUse', 'PostToolUseFailure'] as const
const synchronous = (handler: HookHandler) => handler.type === 'command' && !handler.async && !handler.asyncRewake

/** Claude reads its hooks once, at launch; Bridge refreshes only these in an open chat. */
export const refreshedInOpenChats = (event: string, handler: HookHandler) =>
  events.some((name) => name === event) && synchronous(handler)

// Match repeated declarations in order, without scanning the session per command.
function key(event: string, matcher: string | undefined, source: HookSource, handler: HookHandler) {
  return JSON.stringify([
    event,
    matcher,
    source,
    Object.keys(handler)
      .sort()
      .map((name) => [name, Reflect.get(handler, name)]),
  ])
}

// Claude's native --settings keeps its relay URLs for the entire process.
// Bridge can change its own result checks between calls. Keep native ids
// (including once state) and silence obsolete relays until the next launch.
export function refreshClaudePostHooks(session: PtySession) {
  const hash = session.bearerHash
  if (!hash || !clientHookOperations(session).includes('post-tool')) return
  const { settings, plugins } = userConfigSnapshot(hash, session.cwd)
  const merged = syncedClaudePlugins(settings, plugins)
  const selected = selectEngineHooks('claude', merged.hooks, (group) => merged.sourceByMatcher.get(group)!)
  const existing = new Map<string, RegisteredHook[]>()
  for (const hook of listSession(session.id)) {
    if (
      !registeredBy(session, hook) ||
      hook.source.kind !== 'plugin' ||
      !hook.source.client ||
      !events.some((event) => hook.event === event) ||
      !synchronous(hook.handler)
    )
      continue
    const id = key(hook.event, hook.matcher, hook.source, hook.handler)
    const bucket = existing.get(id) ?? []
    bucket.push(hook)
    existing.set(id, bucket)
  }
  const ordered: RegisteredHook[] = []
  for (const event of events) {
    for (const group of selected.hooks[event] ?? []) {
      const source = selected.sourceByMatcher.get(group)!
      for (const handler of group.hooks) {
        if (!synchronous(handler)) continue
        const match = existing.get(key(event, group.matcher, source, handler))?.shift()
        if (match) {
          delete match.retired
          ordered.push(match)
        } else {
          const hooks = { [event]: [{ matcher: group.matcher, hooks: [handler] }] }
          for (const hook of registerSessionHooks(session.id, hooks, source).values()) {
            hook.offerOnly = true
            ordered.push(hook)
          }
        }
      }
    }
  }
  // The result of one check is the input to the next. A newly approved
  // first check must precede checks already present at process launch.
  const detach = new Set(ordered)
  for (const bucket of existing.values())
    for (const hook of bucket) {
      if (hook.offerOnly) detach.add(hook)
      else hook.retired = true
    }
  if (detach.size) {
    removeSessionHooks(session.id, (hook) => detach.has(hook))
    restoreSessionHooks(session.id, ordered)
  }
}
