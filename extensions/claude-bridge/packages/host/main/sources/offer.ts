// The one question at a start: what to bring into Bridge's own folder. Once it
// is answered or put off, no start reads the folder of another program again.
import type { SourceId, SourceOffer } from '@kamin/bridge-contracts/extension-source'
import { changeLedger, readLedger } from './ledger'
import { listSource, usedBefore } from './transfer'

async function toChoose(source: SourceId): Promise<SourceOffer> {
  const list = await listSource(source)
  return { left: list.items.filter(({ state }) => state === 'new').length, list }
}

const leaving = new Set<SourceId>()

/** `firstUse`: this program started without anything of an earlier use. */
export async function offerFrom(source: SourceId, firstUse = false): Promise<SourceOffer> {
  if (leaving.has(source)) return { left: 0 }
  const { offered, left, fresh } = readLedger(source)
  const first = fresh || !usedBefore(source) || firstUse && !offered ? { fresh: true } : {}
  if (offered) return { left, ...first }
  const offer = await toChoose(source)
  if (offer.left) {
    // The next start will see this use.
    if (firstUse && !fresh) await changeLedger(source, (ledger) => { ledger.fresh = true })
    return { ...offer, ...first }
  }
  // Nothing there. What could not be read is looked at again.
  if (!offer.list?.unreadable.length) await changeLedger(source, (ledger) => { ledger.offered = true })
  return { left: 0 }
}

export async function putOff(source: SourceId): Promise<void> {
  if (leaving.has(source)) return
  leaving.add(source)
  try {
    const { left } = await toChoose(source)
    await changeLedger(source, (ledger) => { Object.assign(ledger, { offered: true, left }) })
  } finally { leaving.delete(source) }
}

/** The person does without these. A chosen hook that is missing stops the
 *  tools of every chat (hooks/user-hooks.ts); one that was given up does not. */
export async function giveUp(source: SourceId, keys: readonly string[]): Promise<void> {
  await changeLedger(source, ({ failed }) => { for (const key of keys) delete failed[key] })
}
