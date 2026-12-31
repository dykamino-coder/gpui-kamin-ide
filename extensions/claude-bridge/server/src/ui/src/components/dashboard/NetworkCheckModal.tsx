import { action } from '../shared/controls'
import modal from '@kamin/bridge-ui/Modal.module.css'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  networkRowsByHost,
  networkProxyLabel,
  networkRowsByPriority,
  type NetworkSnapshot,
} from '../../../../shared/network-check'
import { EngineIcon } from './EngineIcon'
import { api } from '../../services/api-client'
import { AddressRow } from './NetworkAddressRow'
import { NetworkCustomAddress } from './NetworkCustomAddress'
import styles from './NetworkCheckModal.module.css'

const proxyLabel = networkProxyLabel

export function NetworkCheckModal({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [snapshot, setSnapshot] = useState<NetworkSnapshot | null>(null)
  const [error, setError] = useState('')
  const [requesting, setRequesting] = useState(false)
  const alive = useRef(true)
  const failedMethod = useRef('GET')
  const request = async (method = 'GET') => {
    setRequesting(true)
    try {
      const value = await (method === 'POST' ? api.startNetworkCheck() : api.getNetworkCheck())
      if (alive.current) {
        setSnapshot(value)
        setError('')
      }
    } catch {
      if (alive.current) {
        failedMethod.current = method
        setError('Unable to fetch network check. Try again.')
      }
    } finally {
      if (alive.current) setRequesting(false)
    }
  }
  const close = () => {
    // Close while the dialog is still mounted so the browser can return
    // focus to the opener before Preact removes the element.
    dialog.current?.close()
    onClose()
  }
  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  useEffect(() => {
    alive.current = true
    void request()
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!snapshot?.running || error) return
    const timer = setTimeout(() => void request(), 500)
    return () => clearTimeout(timer)
  }, [snapshot, error])
  const count = snapshot?.groups.flatMap((group) => group.rows.filter((row) => !row.notice)) ?? []
  return (
    <dialog
      ref={dialog}
      class={`${modal.modal} ${styles.dialog}`}
      aria-labelledby="network-check-title"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const controls = [
          ...event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled), summary'),
        ]
        const first = controls[0]
        const last = controls[controls.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last?.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first?.focus()
        }
      }}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <div class={modal.header}>
        <h2 class={modal.title} id="network-check-title">
          Network check
        </h2>
        <button class={action.icon} onClick={close} aria-label="Close network check">
          <i class="fa-solid fa-xmark" />
        </button>
      </div>
      <div class={modal.body}>
        <div class={styles.proxy}>Proxy: {snapshot ? proxyLabel(snapshot) : 'Loading…'}</div>
        {error && (
          <p role="alert" class={styles.requestError}>
            {error}{' '}
            <button class={action.compact} onClick={() => void request(failedMethod.current)}>
              Retry
            </button>
          </p>
        )}
        <NetworkCustomAddress />
        {!snapshot && !error && <p role="status">Loading network addresses…</p>}
        <div
          class={styles.columns}
          style={{ '--engine-count': snapshot?.groups.filter((group) => group.icon).length || 1 }}
        >
          {snapshot?.groups
            .filter((group) => group.icon)
            .map((group) => (
              <section key={group.id} class={styles.group} aria-labelledby={`network-${group.id}`}>
                <div class={styles.groupHeading}>
                  {group.icon ? (
                    <EngineIcon engine={{ icon: group.icon }} size={22} />
                  ) : (
                    <i class="fa-solid fa-server" />
                  )}
                  <h3 id={`network-${group.id}`}>{group.name}</h3>
                </div>
                {networkRowsByHost(networkRowsByPriority(group.rows)).map((entry) => (
                  <AddressRow key={entry.host} host={entry.host} rows={entry.rows} />
                ))}
              </section>
            ))}
        </div>
        {snapshot?.groups
          .filter((group) => !group.icon)
          .map((group) => (
            <section key={group.id} class={styles.supplement} aria-labelledby={`network-${group.id}`}>
              <h3 id={`network-${group.id}`}>
                <i class="fa-solid fa-server" aria-hidden="true" /> {group.name}
              </h3>
              {networkRowsByHost(networkRowsByPriority(group.rows)).map((entry) => (
                <AddressRow key={entry.host} host={entry.host} rows={entry.rows} />
              ))}
            </section>
          ))}
      </div>
      <div class={`${modal.footer} ${styles.footer}`}>
        <span role="status">
          {snapshot?.running
            ? `${count.filter((row) => row.state === 'done').length} of ${count.length} checked`
            : snapshot?.finishedAt
              ? `Last run: ${new Date(snapshot.finishedAt).toLocaleString()}`
              : snapshot && 'Last run: Not checked'}
        </span>
        <button
          class={action.primary}
          disabled={requesting || snapshot?.running || !snapshot}
          onClick={() => void request('POST')}
        >
          <i class={`fa-solid ${snapshot?.running ? 'fa-spinner fa-spin' : 'fa-network-wired'}`} />{' '}
          {snapshot?.running ? 'Checking…' : 'Check'}
        </button>
      </div>
    </dialog>
  )
}
