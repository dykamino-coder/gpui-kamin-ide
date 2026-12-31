import type { JSX } from 'preact'
import { ProblemMark } from '../common/ProblemMark'
import { timedTooltip } from '../overlays/Tooltip'
import { failureLabel, type TransportFailure } from '@kamin/bridge-contracts/transport-failure'
import { refusalLabel } from '../../lib/connection-refusal'
import type { ConnectionRefusal } from '@kamin/bridge-contracts/types'

interface ConnectionStatusBadgeProps {
  status: 'connected' | 'connecting' | 'disconnected' | 'error'
  error?: string
  /** The link that carries nothing now (signals/lost-link.ts). */
  lost?: 'workspace' | 'server'
  /** Epoch ms of the scheduled reconnect, when one is pending. */
  nextRetryAt?: number
  /** Which attempt that retry will be. */
  retryAttempt?: number
  /** Why the server keeps refusing the tab (BR-05B). */
  refusal?: ConnectionRefusal
  transportFailure?: TransportFailure
  /** The tab's last workspace upload failed (ConnectionState.workspaceSyncFailed). */
  syncFailed?: boolean
  syncWait?: string
}

/** Hosts without the detailed status may not retry. */
export const SYNC_FAILED_LABEL = 'Workspace sync failed. Hooks, skills and commands may be out of date.'

const COLOR: Record<ConnectionStatusBadgeProps['status'], string> = {
  connected: 'var(--accent-green)',
  connecting: 'var(--accent-yellow)',
  disconnected: 'var(--text-disabled)',
  error: 'var(--accent-red)',
}

/** Backoff ceiling in `connection-manager.ts` — stated so the tooltip can say
 *  how bad the wait can get rather than leaving the user to guess. */
const MAX_BACKOFF_S = 30

/** Tooltip text for a pending reconnect.
 *
 *  Answers the two questions a stalled connection raises — WHEN is the next try,
 *  and do they stop? Retries are unbounded (the delay doubles to a 30s ceiling
 *  and stays there), so saying so is the difference between "wait" and "this is
 *  dead, restart it". A live count of seconds also proves the loop is running. */
export function retryLabel(secondsLeft: number, attempt: number): string {
  const when = secondsLeft <= 0 ? 'now' : `in ${String(secondsLeft)}s`
  const which = attempt > 0 ? `attempt ${String(attempt + 1)} ` : ''
  return `Reconnecting — ${which}${when}. Retries continue (up to ${String(MAX_BACKOFF_S)}s apart).`
}

/** Диск и точка занимают одни и те же 15 пикселей перед названием. */
export function ConnectionStatusBadge({ status, error, lost, nextRetryAt, retryAttempt, refusal, transportFailure, syncFailed, syncWait }: ConnectionStatusBadgeProps): JSX.Element {
  if (status === 'error') {
    return <ProblemMark size={15} reason={error || (transportFailure && failureLabel(transportFailure))} />
  }
  const wait = status !== 'disconnected' && syncWait
  const pending = !wait && nextRetryAt !== undefined && status !== 'connected'
  const synced = !wait && !(syncFailed && status === 'connected')
  const label = lost ? `No connection to ${lost === 'workspace' ? 'KBridge' : 'the Bridge server'}.` : wait ? `${wait} New messages wait for workspace hooks.`
    : synced ? status.charAt(0).toUpperCase() + status.slice(1) : `Connected. ${SYNC_FAILED_LABEL}`
  const reason = refusal ? refusalLabel(refusal) : transportFailure ? failureLabel(transportFailure) : ''
  const prefix = reason && status !== 'connected' ? reason + ' ' : ''
  const countdown = () => {
    const remaining = Math.max(0, (nextRetryAt ?? 0) - Date.now())
    const left = Math.ceil(remaining / 1000)
    return { text: prefix + retryLabel(left, retryAttempt ?? 0), nextMs: remaining ? remaining - (left - 1) * 1000 : 0 }
  }
  const tooltip = wait ? label : pending ? countdown().text : error && !reason ? `${label}: ${error}` : prefix + label
  const color = synced ? COLOR[status] : 'var(--accent-yellow)'
  return (
    <span
      ref={pending ? timedTooltip(countdown) : undefined}
      data-tooltip={tooltip}
      aria-label={prefix + label}
      role="img"
      style={`width:7px;height:7px;margin:0 4px;border-radius:50%;flex-shrink:0;background:${color}`}
    />
  )
}
