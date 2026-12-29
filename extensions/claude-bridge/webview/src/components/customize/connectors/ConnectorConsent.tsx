import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import styles from './ConnectorConsent.module.css'
import { ownErrors } from '../../../lib/own-errors'

/** What a server from the project's files would run, and the one way to start it. */
export function ConnectorConsent({ server }: { server: ExternalMcpServerInfo }): JSX.Element {
  const bridge = useBridge()
  const [starting, setStarting] = useState(false)
  const variables = Object.keys(server.env ?? {})
  const headers = Object.keys(server.headers ?? {})

  async function allow(): Promise<void> {
    setStarting(true)
    try {
      await ownErrors(bridge).toggleMcpServer(server.id, true)
    } catch (err) {
      showToast({ type: 'error', title: server.name, message: err instanceof Error ? err.message : String(err) })
    } finally {
      setStarting(false)
    }
  }

  return (
    <div class={styles.card}>
      <p class={styles.text}>
        {server.url
          ? 'This server came with the project. Chats in the project will send it their tool calls.'
          : 'This server came with the project. It runs this command on your computer with your rights:'}
      </p>
      <pre class={styles.command}>{server.url ?? [server.command, ...(server.args ?? [])].join(' ')}</pre>
      {variables.length > 0 && <p class={styles.note}>Environment variables: {variables.join(', ')}</p>}
      {headers.length > 0 && <p class={styles.note}>Headers: {headers.join(', ')}</p>}
      <div class={styles.actions}>
        <Button variant="primary" disabled={starting} onClick={() => { void allow() }}>
          {starting ? 'Starting…' : 'Allow and start'}
        </Button>
        <span class={styles.note}>If the project changes this entry, you are asked again.</span>
      </div>
    </div>
  )
}
