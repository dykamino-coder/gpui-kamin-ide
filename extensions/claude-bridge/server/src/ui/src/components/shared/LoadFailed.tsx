import button from '@kamin/bridge-ui/Button.module.css'
import styles from './LoadFailed.module.css'

/** Instead of an empty state: the server gave no answer. */
export function LoadFailed({ what, retry }: { what: string; retry: () => unknown }) {
  return (
    <div role="alert" class={styles.failed}>
      <span>Could not load {what}.</span>
      <button type="button" class={[button.btn, button.secondary].join(' ')} onClick={() => void retry()}>
        Try again
      </button>
    </div>
  )
}
