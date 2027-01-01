import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { plural } from '@kamin/bridge-contracts/number-format'

const PREVIEW_CHARS = 80

/** A message that was not sent while the input holds what was typed after it.
 *  The host holds the message. */
export function ReturnedMessage({ message, files, reason, onSettle }: {
  message: string
  files: number
  /** Why it came back; settled together with the card. */
  reason?: string | undefined
  onSettle: (putBack: boolean) => void
}): JSX.Element {
  const line = message.replace(/\s+/g, ' ').trim()
  const preview = line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line
  const attached = files ? ` (${plural(files, 'attached file')})` : ''
  return <div role="alert" data-workspace-draft="returned" class="ws-draft-status">
    <span><i class="fas fa-rotate-left" aria-hidden="true" />
      <span>{reason && <>{reason}<br /></>}Your message was not sent{preview ? <>: <q>{preview}</q></> : ''}{attached}. What you typed after it stays in the input.</span></span>
    <div><Button size="compact" onClick={() => onSettle(true)}>Put it back in front</Button>
      <Button size="compact" variant="danger" onClick={() => onSettle(false)}>Discard it</Button></div>
  </div>
}
