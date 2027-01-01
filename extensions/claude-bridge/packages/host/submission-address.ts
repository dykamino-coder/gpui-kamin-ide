// Where a message goes: the chat and the engine it was written for.
import type { Delivery } from './submission-state.js'

export type Address = Pick<Delivery, 'chatKey' | 'conversation' | 'engine' | 'cwd'>

export type Target = Address & Pick<Delivery, 'model' | 'effort'> & {
  /** May transmit a new message. */
  session: string | undefined
  /** May confirm an old attempt even before the new session can send. */
  receiptSession?: string | undefined
  /** Every name the chat has had, once it has had more than one. */
  continuedFrom?: string[]
  leaving?: string
}

/** Only routing fields can come from a page. Attempt and receipt state belong to the journal. */
export function submissionAddress(target: Address, supplied?: unknown): Address {
  if (supplied === undefined) {
    return { conversation: target.conversation, engine: target.engine, cwd: target.cwd, ...(target.chatKey && { chatKey: target.chatKey }) }
  }
  const { conversationId, engine, cwd, chatKey } = supplied as Record<string, unknown>
  if (chatKey !== undefined && (typeof chatKey !== 'string' || !/^conversation-[a-f0-9-]{36}$/.test(chatKey))) throw new Error('Invalid chat key')
  if (typeof conversationId !== 'string' || conversationId.length > 1024 || typeof engine !== 'string' || !engine ||
      engine.length > 128 || typeof cwd !== 'string' || cwd.length > 32768) throw new Error('Invalid submission address')
  return { conversation: conversationId, engine, cwd, ...(typeof chatKey === 'string' && { chatKey }) }
}

/** The person picked another engine and the chat has not moved yet: an address
 *  that names the engine it leaves, as every page still does, means the picked one. */
export function follow<T extends Address>(route: T, { leaving, engine, model, effort }: Target): T {
  return leaving && route.engine === leaving ? { ...route, engine, model, effort } : route
}

/** The person's pick takes along what waits for the chat. True when any of it was for another engine. */
export function readdress(waiting: Delivery[], { engine, model, effort }: Target): boolean {
  const left = waiting.filter(delivery => !delivery.returning && delivery.engine !== engine)
  for (const delivery of left) Object.assign(delivery, { engine, model, effort })
  return left.length > 0
}

/** A message keeps the name the chat had when it was written: the first engine switch gives the
 *  chat another one, and a page learns it only from the next list. */
export function matches(route: Address, target: Pick<Target, 'chatKey' | 'conversation' | 'engine' | 'cwd' | 'continuedFrom'>) {
  const named = !route.conversation || route.conversation === target.conversation || !!target.continuedFrom?.includes(route.conversation)
  return (route.chatKey ? route.chatKey === target.chatKey && named
    : !!route.conversation && route.conversation === target.conversation && route.cwd === target.cwd) && route.engine === target.engine
}
