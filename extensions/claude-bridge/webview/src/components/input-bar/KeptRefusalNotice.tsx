import type { JSX } from 'preact'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { MAX_DRAFT_BYTES, formatBytes, utf8Bytes } from '@kamin/bridge-contracts/workspace-draft'
import { WidgetHeader } from '../widgets/WidgetHeader'
import { WidgetBody } from '../widgets/WidgetBody'
import { WidgetActions } from '../widgets/WidgetActions'
import { WidgetButton } from '../widgets/WidgetButton'
import { dropKept, keptRefusals, type KeptRefusal } from '../../signals/kept-refusals'
import { showToast } from '../../signals/toasts'
import styles from './ResumeNotFoundNotice.module.css'
import { errorText, ownErrors } from '../../lib/own-errors'

/** Takes a kept refusal back from the host: into the input when both fit in a
 *  draft, else it stays kept and the person is told why. */
export async function putBack(bridge: KaminBridgeApi, tabId: string, item: KeptRefusal, input: string): Promise<void> {
  const together = utf8Bytes(input) + item.bytes
  if (together > MAX_DRAFT_BYTES) {
    showToast({ type: 'error', title: 'Message delivery', message:
      `Together with the input it is ${formatBytes(together)}; the input holds ${formatBytes(MAX_DRAFT_BYTES)}. ` +
      'Clear or shorten the input first.' })
    return
  }
  await resolveKept(bridge, tabId, item.id, 'restore')
}

export async function resolveKept(bridge: KaminBridgeApi, tabId: string, id: string, action: 'restore' | 'discard'): Promise<void> {
  try {
    const result = await ownErrors(bridge).resolveKeptRefusal(tabId, id, action)
    dropKept(tabId, id)
    if (result === 'missing') showToast({ type: 'info', title: 'Message delivery', message: 'This message is no longer pending.' })
  } catch (error) {
    const message = action === 'restore'
      ? `Could not confirm recovery: ${errorText(error)}. Check the input and attached files, then try again.`
      : `Could not confirm removal: ${errorText(error)}`
    showToast({ type: 'error', title: 'Message delivery', message })
  }
}

/** One card per refused message the input could not take back. */
export function KeptRefusalNotice({ bridge, tabId, input }: {
  bridge: KaminBridgeApi
  tabId: string
  /** The input's text now. */
  input: () => string
}): JSX.Element | null {
  const kept = keptRefusals.value.get(tabId)
  if (!kept?.length) return null
  return (
    <>
      {kept.map((item) => (
        <div role="alert" class={styles.card} key={item.id}>
          <WidgetHeader icon="fas fa-triangle-exclamation" title="Refused message kept" />
          <WidgetBody>
            <div class="widget-message">{item.warning}</div>
          </WidgetBody>
          <WidgetActions>
            <WidgetButton variant="accept" onClick={() => void putBack(bridge, tabId, item, input())} label="Put back" />
            <WidgetButton
              variant="dismiss"
              onClick={() => void resolveKept(bridge, tabId, item.id, 'discard')}
              label="Discard"
            />
          </WidgetActions>
        </div>
      ))}
    </>
  )
}
