// What was brought from another program: the fingerprints of each thing there
// and here right after its transfer, and the transfers that failed. Without it
// a thing removed in Bridge would look like a new one.
import { createHmac, randomBytes } from 'node:crypto'
import type { SourceId } from '@kamin/bridge-contracts/extension-source'
import { readOwn, writeOwn } from '../own-files'
import { ordered } from '../sync/project-hooks'
import { objectOf } from './found'

export interface Taken { theirs: string; ours: string }
export interface Failure { name: string; error: string; detail?: string }
export interface Ledger {
  taken: Record<string, Taken>
  failed: Record<string, Failure>
  /** The person was asked at a start what to bring, and has answered. */
  offered: boolean
  /** Not brought when they put the choice off. */
  left: number
  /** Bridge was first used on this computer when it already had its own folder. */
  fresh?: true
}

export function readLedger(source: SourceId): Ledger {
  const kept = objectOf(readOwn('sources')[source])
  return {
    taken: objectOf(kept.taken) as Ledger['taken'], failed: objectOf(kept.failed) as Ledger['failed'],
    offered: kept.offered === true, left: Number(kept.left) || 0, ...(kept.fresh === true ? { fresh: true } : {}),
  }
}

/** What was chosen in any program and did not come, by key. */
export const allFailed = (): Array<[string, Failure]> =>
  Object.keys(readOwn('sources')).flatMap((source) => Object.entries(readLedger(source as SourceId).failed))

export function changeLedger(source: SourceId, change: (ledger: Ledger) => void): void {
  const all = readOwn('sources')
  const ledger = readLedger(source)
  change(ledger)
  all[source] = { ...objectOf(all[source]), ...ledger }
  writeOwn('sources', all)
}

// The fingerprints are of texts with keys and passwords in them. The salt lies
// with the secrets, so the ledger alone does not let anyone try values.
let salt = ''

/** `keep`: fingerprints made now are written down. */
export function fingerprinter(keep: boolean): (value: unknown) => string {
  const credentials = readOwn('credentials')
  if (typeof credentials.sourcesSalt === 'string') salt = credentials.sourcesSalt
  else {
    salt ||= randomBytes(16).toString('hex')
    if (keep) writeOwn('credentials', { ...credentials, sourcesSalt: salt })
  }
  const key = salt
  return (value) => createHmac('sha256', key).update(Buffer.isBuffer(value) ? value : JSON.stringify(ordered(value)) ?? '').digest('hex').slice(0, 32)
}
