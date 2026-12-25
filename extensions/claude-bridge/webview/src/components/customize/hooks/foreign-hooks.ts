// Hooks of another program among those of the chat. The chat's list names a
// hook by what it does, not by the file it is from.
import type { ForeignHook } from '@kamin/bridge-contracts/api-hooks'
import type { FlatHook, FlatHookHandler } from './HookDetail'

const same = (a: FlatHook, b: ForeignHook): boolean =>
  a.event === b.event && a.matcher === b.matcher && JSON.stringify(a.handler) === JSON.stringify(b.handler)

export const foreignOf = (hook: FlatHook, others: ForeignHook[]): ForeignHook | undefined =>
  hook.source.kind === 'user' ? others.find(other => same(hook, other)) : undefined

/** The chat's hooks and those that are off: no chat runs them, so its list does not have them. */
export function withTurnedOff(active: FlatHook[], others: ForeignHook[]): FlatHook[] {
  return [...active, ...others
    .filter(other => !other.enabled && !active.some(hook => same(hook, other)))
    .map(({ id, event, matcher, handler, from }) => (
      { id, event, matcher, handler: handler as unknown as FlatHookHandler, matcherIdx: 0, off: true, source: { kind: 'user', from } }))]
}
