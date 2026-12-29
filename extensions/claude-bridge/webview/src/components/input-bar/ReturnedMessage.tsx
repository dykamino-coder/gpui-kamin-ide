import { Button } from '../ui/Button'
import type { JSX } from 'preact'

const PREVIEW_CHARS = 80

/** A message that was not sent while the input holds what was typed after it.
 *  One card and one pair of actions, whether this page or the host holds the
 *  message: where it is kept is nothing the person has to know. */
export function ReturnedMessage({ message, files, reason, onSettle }: {
  message: string
  files: number
  /** Why it came back; settled together with the card. */
  reason?: string | undefined
  onSettle: (putBack: boolean) => void
}): JSX.Element {
  const line = message.replace(/\s+/g, ' ').trim()
  const preview = line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line
  const attached = files ? ` (${files} attached file${files === 1 ? '' : 's'})` : ''
  return <div role="alert" data-workspace-draft="returned" class="ws-draft-status">
    <span><i class="fas fa-rotate-left" aria-hidden="true" />
      <span>{reason && <>{reason}<br /></>}Your message was not sent{preview ? <>: <q>{preview}</q></> : ''}{attached}. What you typed after it stays in the input.</span></span>
    <div><Button size="compact" onClick={() => onSettle(true)}>Put it back in front</Button>
      <Button size="compact" variant="danger" onClick={() => onSettle(false)}>Discard it</Button></div>
  </div>
}
