import { useEffect, useState } from 'preact/hooks'
import { lostLink } from '../../signals/lost-link'
import notice from './LoopWarning.module.css'
import styles from './LostLinkNotice.module.css'

const MEANWHILE = {
  chat: 'You can go on writing: your messages are sent when it is back.',
  console: 'What you type here goes into the input of the chat.',
  settings: 'Changes cannot be saved until it is back.',
  welcome: 'A chat can be opened when it is back.',
}

/** Nothing gets through: said where the person looks, for as long as it lasts. */
export function LostLinkNotice({ place }: { place: keyof typeof MEANWHILE }) {
  const link = lostLink.value
  const [, tick] = useState(0)
  const since = link?.since
  useEffect(() => {
    if (since === undefined) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [since])
  if (!link) return null
  const seconds = Math.max(0, Math.round((Date.now() - link.since) / 1000))
  return (
    <div class={`${notice.notice} ${styles.lost}`} role="status" aria-live="polite" data-lost-link={link.to} data-place={place}>
      <i class="fas fa-triangle-exclamation" aria-hidden="true" />
      <span>
        <strong>No connection to {link.to === 'workspace' ? 'KBridge' : 'the Bridge server'}</strong>{' '}
        {/* Not announced every second. */}
        <span aria-hidden="true">({seconds} s)</span>. {MEANWHILE[place]}
        {place === 'chat' && link.to === 'workspace' && ' Keep this page open.'}
      </span>
    </div>
  )
}
