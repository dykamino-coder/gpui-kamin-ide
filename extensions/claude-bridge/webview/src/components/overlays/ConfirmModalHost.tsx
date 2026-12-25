import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { signal } from '@preact/signals'
import { createPortal } from 'preact/compat'
import { answerConfirm, confirmRequest } from '../../signals/confirm'
import { ConfirmModal } from './ConfirmModal'

/** The web client shows several roots in one page, each with a host: one is enough. */
const hosts = signal<readonly symbol[]>([])

/** Shows the question of signals/confirm.ts over the whole page: the root it is
 *  mounted in may be hidden behind another one. */
export function ConfirmModalHost(): JSX.Element | null {
  const [host] = useState(() => Symbol('confirm'))
  useEffect(() => {
    hosts.value = [...hosts.peek(), host]
    return () => {
      hosts.value = hosts.peek().filter(one => one !== host)
      if (!hosts.peek().length) answerConfirm(false)
    }
  }, [])
  const request = confirmRequest.value
  if (!request || hosts.value[0] !== host) return null
  return createPortal(<ConfirmModal
    title={request.title}
    text={request.text}
    confirmLabel={request.confirmLabel}
    onConfirm={() => answerConfirm(true)}
    onCancel={() => answerConfirm(false)}
  />, document.body) as JSX.Element
}
