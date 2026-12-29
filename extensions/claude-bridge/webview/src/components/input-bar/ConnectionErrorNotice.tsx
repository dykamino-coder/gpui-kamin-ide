import { Button } from '../ui/Button'
/** The tab's connection error. A refusal the server says would repeat is held
 *  without automatic retries (connection-manager `heldRefusal`), so the notice
 *  carries the user's Retry; without `onRetry` it only names the error. */
export function ConnectionErrorNotice({ error, onRetry }: { error: string; onRetry?: () => void }) {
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
