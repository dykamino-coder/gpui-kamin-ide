import { useEffect, useRef, useState } from 'preact/hooks'
import {
  networkErrorDetail,
  type NetworkRoute,
  type NetworkRow,
  type NetworkSnapshot,
} from '../../../../shared/network-check'
import { EngineIcon } from './EngineCards'
import { api } from '../../services/api-client'
import styles from './NetworkCheckModal.module.css'

function proxyLabel(route: NetworkRoute): string {
  return route.enabled ? `On (${route.address})` : 'Off'
}

function AddressRow({ row }: { row: NetworkRow }) {
  const [expanded, setExpanded] = useState(false)
  const failed = row.result && !row.result.reachable
  const detail = row.result ? networkErrorDetail(row.result) : ''
  const result = row.result
  return (
    <div class={styles.row}>
      <div class={styles.addressCell}>
        {failed ? (
          <div class={styles.errorAddress}>
            <button
              class={styles.address}
              aria-describedby={`${row.id}-error`}
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {row.url}
            </button>
            <div id={`${row.id}-error`} role="tooltip" class={`${styles.tooltip} ${expanded ? styles.expanded : ''}`}>
              {detail}
            </div>
          </div>
        ) : (
          <span class={styles.address}>{row.url}</span>
        )}
        <span class={styles.purpose}>{row.purpose}</span>
        <span class={styles.meta}>
          {row.required ? 'Required' : 'Optional'} · {row.route.applies ? `Via ${row.route.address}` : 'Direct'} · TLS
          verification {row.route.tlsVerify ? 'on' : 'off'}
        </span>
      </div>
      <div class={styles.result} aria-live="polite">
        <strong>
          {row.state === 'idle'
            ? 'Not checked'
            : row.state === 'queued'
              ? 'Queued'
              : row.state === 'running'
                ? 'Checking…'
                : result?.reachable
                  ? 'Reachable'
                  : 'Unavailable'}
        </strong>
        {result && (
          <>
            <span class={styles.meta}>
              {result.elapsedMs} ms{result.status !== null ? ` · HTTP ${result.status}` : ''}
            </span>
            <time class={styles.meta} dateTime={result.checkedAt}>
              Last checked: {new Date(result.checkedAt).toLocaleTimeString()}
            </time>
            <details class={styles.observations}>
              <summary>Connection details</summary>
              <span>DNS: {result.dns}</span>
              <span>TCP: {result.tcp ? 'Connected' : 'Not connected'}</span>
              {result.certificate && (
                <>
                  <span>Certificate: {result.certificate.subject}</span>
                  <span>Issuer: {result.certificate.issuer}</span>
                  <span>
                    Valid: {result.certificate.validFrom} — {result.certificate.validTo}
                  </span>
                  <span>SHA-256: {result.certificate.fingerprint}</span>
                  <span>{result.certificate.authorized ? 'Certificate trusted' : result.certificate.error}</span>
                </>
              )}
            </details>
          </>
        )}
      </div>
    </div>
  )
}

export function NetworkCheckModal({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [snapshot, setSnapshot] = useState<NetworkSnapshot | null>(null)
  const [error, setError] = useState('')
  const [requesting, setRequesting] = useState(false)
  const alive = useRef(true)
  const request = async (method = 'GET') => {
    setRequesting(true)
    try {
      const value = await (method === 'POST' ? api.startNetworkCheck() : api.getNetworkCheck())
      if (alive.current) {
        setSnapshot(value)
        setError('')
      }
    } catch {
      if (alive.current) setError('Unable to fetch network check. Try again.')
    } finally {
      if (alive.current) setRequesting(false)
    }
  }
  useEffect(() => {
    alive.current = true
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    void request()
    return () => {
      alive.current = false
      dialog.current?.close()
      previous?.focus()
    }
  }, [])
  useEffect(() => {
    if (!snapshot?.running || error) return
    const timer = setTimeout(() => void request(), 500)
    return () => clearTimeout(timer)
  }, [snapshot, error])
  const count = snapshot?.groups.flatMap((group) => group.rows) ?? []
  return (
    <dialog
      ref={dialog}
      class={styles.dialog}
      aria-labelledby="network-check-title"
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), summary')]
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
        onClose()
      }}
    >
      <div class={styles.heading}>
        <h2 id="network-check-title">Network check</h2>
        <button class={styles.close} onClick={onClose} aria-label="Close network check">
          <i class="fa-solid fa-xmark" />
        </button>
      </div>
      <div class={styles.body}>
        <div class={styles.proxy}>
          <strong>Proxy: {snapshot ? proxyLabel(snapshot.currentProxy) : 'Loading…'}</strong>
          {snapshot && (
            <span class={styles.meta}>{snapshot.currentProxy.source} · Effective route shown for each address</span>
          )}
        </div>
        {error && (
          <p role="alert" class={styles.requestError}>
            {error} <button onClick={() => void request()}>Retry</button>
          </p>
        )}
        {!snapshot && !error && <p role="status">Loading network addresses…</p>}
        {snapshot?.groups.map((group) => (
          <section key={group.id} class={styles.group} aria-labelledby={`network-${group.id}`}>
            <div class={styles.groupHeading}>
              {group.icon ? <EngineIcon engine={{ icon: group.icon }} size={22} /> : <i class="fa-solid fa-server" />}
              <h3 id={`network-${group.id}`}>{group.name}</h3>
            </div>
            <p class={styles.groupRoute}>
              Proxy: {proxyLabel(group.route)} · {group.route.source}
            </p>
            {group.rows.map((row) => (
              <AddressRow key={row.id} row={row} />
            ))}
          </section>
        ))}
      </div>
      <div class={styles.footer}>
        <span role="status">
          {snapshot?.running
            ? `${count.filter((row) => row.state === 'done').length} of ${count.length} checked`
            : snapshot?.finishedAt
              ? `Last run: ${new Date(snapshot.finishedAt).toLocaleString()}`
              : 'Checks run from this server. Any HTTP response means reachable.'}
        </span>
        <button
          class={styles.check}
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
