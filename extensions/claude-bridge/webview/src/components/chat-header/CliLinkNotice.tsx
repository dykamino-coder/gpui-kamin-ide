import { useEffect, useState } from 'preact/hooks'
import { cliLinks } from '../../signals/cli-link'
import { tabs } from '../../signals/tabs'
import { lostLink } from '../../signals/lost-link'
import styles from './LoopWarning.module.css'

/** The Claude CLI does not answer Bridge: one state for as long as it lasts.
 *  What becomes of a message is what its queue does (cli-submissions.ts). */
export function CliLinkNotice({ tabId }: { tabId: string }) {
  const connected = !lostLink.value && tabs.value.find((t) => t.id === tabId)?.status === 'connected'
  const link = connected ? cliLinks.value.get(tabId) : undefined
  const [, tick] = useState(0)
  const since = link?.since
  useEffect(() => {
    if (since === undefined) return
    const timer = setInterval(() => tick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [since])
  if (!link) return null
  const seconds = Math.max(0, Math.round((Date.now() - link.since) / 1000))
  return (
    <div class={styles.notice} role="status" aria-live="polite" data-cli-link-notice={link.state}>
      <span>
        {link.state === 'lost' ? 'Claude CLI is not responding' : 'Claude CLI has not connected to Bridge since it started'}{' '}
        {/* Not announced every second. */}
        <span aria-hidden="true">({seconds} s)</span>. New messages wait up to 30 s, then return to the input.
        {link.state === 'never' ? ' The terminal shows what the CLI is doing.' : ''}
      </span>
    </div>
  )
}
