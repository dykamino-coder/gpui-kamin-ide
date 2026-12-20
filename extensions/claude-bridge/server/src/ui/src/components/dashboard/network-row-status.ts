import type { NetworkRow } from '../../../../shared/network-check'

type RowStatus = 'reachable' | 'unconfirmed' | 'unavailable' | 'running' | 'queued' | 'idle'
export const rowStatus = (row: NetworkRow): RowStatus =>
  row.state === 'done'
    ? row.result?.reachable
      ? row.result.serviceConfirmed === false
        ? 'unconfirmed'
        : 'reachable'
      : 'unavailable'
    : row.state
// One line per host: the worst operation decides the mark.
export const severity: RowStatus[] = ['unavailable', 'running', 'queued', 'unconfirmed', 'idle', 'reachable']
export const statusLabel: Record<RowStatus, string> = {
  reachable: 'Reachable',
  unconfirmed: 'Generic response; service not confirmed',
  unavailable: 'Unavailable',
  idle: 'Not checked',
  running: 'Checking',
  queued: 'Checking',
}
export const statusIcon: Record<RowStatus, string> = {
  reachable: 'fa-check',
  unconfirmed: 'fa-circle-question',
  unavailable: 'fa-xmark',
  running: 'fa-spinner fa-spin',
  queued: 'fa-spinner fa-spin',
  idle: 'fa-circle',
}
