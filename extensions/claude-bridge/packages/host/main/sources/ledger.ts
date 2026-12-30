// What was brought from another program: the fingerprints of each thing there
// and here right after its transfer, and the transfers that failed. Without it
// a thing removed in Bridge would look like a new one.
import { createHmac, randomBytes } from 'node:crypto'
import type { SourceId } from '@kamin/bridge-contracts/extension-source'
import { changeOwn, readOwn } from '../own-files'
import { ordered } from '../sync/project-hooks'
import { objectOf } from './found'

export interface Taken { theirs: string; ours: string }
export interface Failure { name: string; error: string; detail?: string; partial?: true }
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
  return ledgerOf(readOwn('sources')[source])
}

function ledgerOf(value: unknown): Ledger {
  const kept = objectOf(value)
  return {
    taken: objectOf(kept.taken) as Ledger['taken'], failed: objectOf(kept.failed) as Ledger['failed'],
    offered: kept.offered === true, left: Number(kept.left) || 0, ...(kept.fresh === true ? { fresh: true } : {}),
  }
}

/** What was chosen in any program and did not come, by key. */
export const allFailed = (): Array<[string, Failure]> =>
  Object.keys(readOwn('sources')).flatMap((source) => Object.entries(readLedger(source as SourceId).failed))

export function changeLedger(source: SourceId, change: (ledger: Ledger) => void) {
  return changeOwn('sources', all => {
    const ledger = ledgerOf(all[source])
    change(ledger)
    all[source] = { ...objectOf(all[source]), ...ledger }
  })
}

// The fingerprints are of texts with keys and passwords in them. The salt lies
// with the secrets, so the ledger alone does not let anyone try values.
let salt = ''

/** `keep`: fingerprints made now are written down. */
export async function fingerprinter(keep: boolean): Promise<(value: unknown) => string> {
  const credentials = readOwn('credentials')
  if (typeof credentials.sourcesSalt === 'string') salt = credentials.sourcesSalt
  else {
    salt ||= randomBytes(16).toString('hex')
    if (keep) await changeOwn('credentials', data => {
      if (typeof data.sourcesSalt === 'string') { salt = data.sourcesSalt; return false }
      data.sourcesSalt = salt
    })
  }
  const key = salt
  return (value) => createHmac('sha256', key).update(Buffer.isBuffer(value) ? value : JSON.stringify(ordered(value)) ?? '').digest('hex').slice(0, 32)
}
