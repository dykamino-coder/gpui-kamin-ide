import { useBridge } from '../../hooks/useBridge'
import { openBridgeDashboard } from '../../signals/agent'
import type { EngineRefusal } from '../../signals/engine-refusal'
import { modelMenuRequest } from '../../signals/ui'
import { Button } from '../ui/Button'
/** The tab's connection error. A refusal the server says would repeat is held
 *  without automatic retries (connection-manager `heldRefusal`), so the notice
 *  carries the user's Retry; without `onRetry` it only names the error. */
export function ConnectionErrorNotice({ error, refusal, onRetry }: {
  error: string
  refusal?: EngineRefusal | null
  onRetry?: () => void
}) {
  const bridge = useBridge()
  if (refusal) return (
    <div role="status" class="engine-refusal">
      <i class="fas fa-plug" aria-hidden="true" />
      <strong data-tooltip={refusal.reason}>{refusal.message}</strong>
      {refusal.kind === 'sign-in' ? (
        <Button size="bare" class="engine-sign-in" title="Sign in on the Bridge dashboard"
          onClick={() => openBridgeDashboard(bridge)}>{refusal.next}</Button>
      ) : <span>{refusal.next}</span>}
      <div class="engine-refusal-actions">
        <Button size="compact" variant="primary" onClick={() => { modelMenuRequest.value = { at: Date.now() } }}>
          Switch engine
        </Button>
        <Button size="compact" variant="ghost" class="engine-retry" onClick={onRetry}>Retry</Button>
      </div>
    </div>
  )
  return (
    <div role="alert" class="session-limit-notice">
      {error}
      {onRetry && (
        <>
          {' '}
          <Button size="compact" class="session-retry" onClick={onRetry}>
            Retry
          </Button>
        </>
      )}
    </div>
  )
}
