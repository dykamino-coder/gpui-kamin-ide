import { isDeepStrictEqual } from 'node:util'

type Group<H> = { matcher?: string; hooks: H[] }
export type HookSelection<H> = { event: string; matcher?: string; handler: H }
export type HookDraft<H> = HookSelection<H> & {
  index?: { matcherIdx: number; handlerIdx: number }
  original?: HookSelection<H>
}

// Called on freshly read settings, just before a single atomic file replacement.
// Indices belong to the original event, even when the editor changes the event.
export function editHook<H>(hooks: Record<string, Group<H>[]>, draft: HookDraft<H>): void {
  const { event, matcher, handler, original, index } = draft
  if (!event || (event in Object.prototype && !Object.hasOwn(hooks, event))) throw new Error('Invalid hook event')
  const destination = hooks[event] ?? []
  if (!Array.isArray(destination)) throw new Error('Invalid hook group')
  if (index) {
    const from = original?.event ?? event
    const { matcherIdx, handlerIdx } = index
    const source = hooks[from]
    const group = source?.[matcherIdx]
    if (!Number.isInteger(matcherIdx) || !Number.isInteger(handlerIdx) || !Array.isArray(source) ||
        !Array.isArray(group?.hooks) || !group.hooks[handlerIdx] ||
        (original && (original.matcher !== group.matcher || !isDeepStrictEqual(original.handler, group.hooks[handlerIdx])))) {
      throw new Error('Hook not found or changed. Refresh the list before editing.')
    }
    if (from === event && (group.matcher === matcher || group.hooks.length === 1)) {
      group.matcher = matcher
      group.hooks[handlerIdx] = handler
      return
    }
    // A matcher covers the entire group. Split off only the edited handler.
    group.hooks.splice(handlerIdx, 1)
    if (!group.hooks.length) source.splice(matcherIdx, 1)
    if (!source.length) delete hooks[from]
  }
  destination.push({ matcher, hooks: [handler] })
  hooks[event] = destination
}
