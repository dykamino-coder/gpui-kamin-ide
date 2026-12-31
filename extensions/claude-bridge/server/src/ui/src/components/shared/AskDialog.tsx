import button from '@kamin/bridge-ui/Button.module.css'
import { asked } from '../../signals/ask'
import styles from './AskDialog.module.css'
import { Modal } from './Modal'

/** The one dialog of the page for questions and failures; see signals/ask.ts. */
export function AskDialog() {
  const question = asked.value
  if (!question) return null
  const { title, text, action, answer } = question
  return (
    <Modal
      isOpen
      onClose={() => answer(false)}
      title={title}
      size="sm"
      footer={
        <>
          <button type="button" class={[button.btn, button.ghost].join(' ')} autoFocus onClick={() => answer(false)}>
            {action ? 'Cancel' : 'Close'}
          </button>
          {action && (
            <button type="button" class={[button.btn, button.danger].join(' ')} onClick={() => answer(true)}>
              {action}
            </button>
          )}
        </>
      }
    >
      <p class={styles.text} role={action ? undefined : 'alert'}>
        {text}
      </p>
    </Modal>
  )
}
