import type { Delivery } from './submission-state.js'
import type { SentDraft } from './submission-window.js'

export type Target = Pick<Delivery, 'conversation' | 'engine' | 'cwd' | 'model' | 'effort'> & { session: string | undefined }
export interface DeliveryPort {
  owner?(): () => boolean
  target(tab: string): Target | undefined
  wake(tab: string): void
  send(tab: string, text: string, id: string, source?: SentDraft): boolean
  steer(tab: string, id: string): void
  restore(tab: string, items: SentDraft[], ids: string[]): boolean | Promise<boolean>
  rescue(destination: Pick<Target, 'cwd' | 'engine' | 'model' | 'effort'>): string
}

export function matches(route: Delivery, target: Target) {
  return route.conversation === target.conversation && route.engine === target.engine && route.cwd === target.cwd
}

/** A returned draft has exactly one model selector. Separate incompatible picks. */
export function bySelection<T extends { delivery: Delivery }>(rows: T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const { engine, model, effort, cwd } = row.delivery
    const key = JSON.stringify([cwd, engine, model, effort])
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }
  return [...groups.values()]
}
