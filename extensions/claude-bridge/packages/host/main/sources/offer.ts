// The one question at a start: what to bring into Bridge's own folder. Once it
// is answered or put off, no start reads the folder of another program again.
import type { SourceId, SourceOffer } from '@kamin/bridge-contracts/extension-source'
import { changeLedger, readLedger } from './ledger'
import { listSource } from './transfer'

async function toChoose(source: SourceId): Promise<SourceOffer> {
  const list = await listSource(source)
  return { left: list.items.filter(({ state }) => state === 'new').length, list }
}

export async function offerFrom(source: SourceId): Promise<SourceOffer> {
  const { offered, left } = readLedger(source)
  if (offered) return { left }
  const offer = await toChoose(source)
  if (offer.left) return offer
  // Nothing there. What could not be read is looked at again.
  if (!offer.list?.unreadable.length) changeLedger(source, (ledger) => { ledger.offered = true })
  return { left: 0 }
}

export async function putOff(source: SourceId): Promise<void> {
  const { left } = await toChoose(source)
  changeLedger(source, (ledger) => { Object.assign(ledger, { offered: true, left }) })
}

/** The person does without these. A chosen hook that is missing stops the
 *  tools of every chat (hooks/user-hooks.ts); one that was given up does not. */
export function giveUp(source: SourceId, keys: readonly string[]): void {
  changeLedger(source, ({ failed }) => { for (const key of keys) delete failed[key] })
}
