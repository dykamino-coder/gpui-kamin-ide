import { useEffect, useRef, useState } from 'preact/hooks'
import {
  networkErrorDetail,
  networkAddressLabel,
  networkProxyLabel,
  networkRowsByPriority,
  type NetworkRow,
  type NetworkSnapshot,
} from '../../../../shared/network-check'
import { EngineIcon } from './EngineCards'
import { api } from '../../services/api-client'
import styles from './NetworkCheckModal.module.css'

const proxyLabel = networkProxyLabel

function AddressRow({ row }: { row: NetworkRow }) {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const tooltip = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const result = row.result
  const status =
    row.state === 'done'
      ? result?.reachable
        ? result.serviceConfirmed === false
          ? 'unconfirmed'
          : 'reachable'
        : 'unavailable'
      : row.state
  const icon =
    status === 'reachable'
      ? 'fa-check'
      : status === 'unconfirmed'
        ? 'fa-circle-question'
        : status === 'unavailable'
          ? 'fa-xmark'
          : status === 'running' || status === 'queued'
            ? 'fa-spinner fa-spin'
            : 'fa-circle'
  const label =
    status === 'reachable'
      ? 'Reachable'
      : status === 'unconfirmed'
        ? 'Generic response; service not confirmed'
        : status === 'unavailable'
          ? 'Unavailable'
          : status === 'idle'
            ? 'Not checked'
            : 'Checking'
  const host = networkAddressLabel(row)
  useEffect(() => {
    if (!open) return
    const place = () => {
      const rect = button.current?.getBoundingClientRect()
      const box = tooltip.current?.getBoundingClientRect()
      if (!rect || !box) return
      const below = rect.bottom + 6
      setPosition({
        top: below + box.height <= window.innerHeight - 12 ? below : Math.max(12, rect.top - box.height - 6),
        left: Math.max(12, Math.min(rect.left, window.innerWidth - box.width - 12)),
      })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])
  return (
    <div class={styles.row} data-network-row={row.id}>
      <button
        ref={button}
        class={`${styles.address} ${row.required ? '' : styles.optional}`}
        aria-label={`${host}: ${label}`}
        aria-describedby={`${row.id}-detail`}
        aria-expanded={open}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => {
          if (!pinned && document.activeElement !== button.current) setOpen(false)
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          setOpen(false)
          setPinned(false)
        }}
        onClick={() => {
          setPinned(!pinned)
          setOpen(!pinned)
        }}
      >
        <i class={`fa-solid ${icon} ${styles.status}`} data-network-status={status} aria-hidden="true" />
        <span>{host}</span>
      </button>
      <div ref={tooltip} id={`${row.id}-detail`} role="tooltip" hidden={!open} class={styles.tooltip} style={position}>
        <strong>
          {result
            ? result.reachable
              ? `${result.serviceConfirmed === false ? `${label} · ` : ''}${result.elapsedMs} ms${result.status !== null ? ` · HTTP ${result.status}` : ''}`
              : networkErrorDetail(result)
            : label}
        </strong>
        <span>
          {row.purpose}
          {!row.notice && (
            <>
              {' · '}
              {row.required ? 'Required' : 'Optional'}
            </>
          )}
        </span>
        <span>
          {row.route.applies ? `Via ${row.route.address}` : 'Direct'} · {row.route.source} · TLS verification{' '}
          {row.route.tlsVerify ? 'on' : 'off'}
        </span>
        {row.route.chain && <span>{row.route.chain}</span>}
        {!row.notice && (
          <span>
            {row.method} {new URL(row.url).pathname} · Expected HTTP {row.expectedStatuses.join(', ')}
          </span>
        )}
        {result?.checkedAt && <span>Checked: {new Date(result.checkedAt).toLocaleString()}</span>}
        {result?.certificate && (
          <span>
            Certificate: {result.certificate.subject} · {result.certificate.issuer} ·{' '}
            {result.certificate.authorized ? 'Trusted' : result.certificate.error} · {result.certificate.validFrom} —{' '}
            {result.certificate.validTo}
          </span>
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
  const count = snapshot?.groups.flatMap((group) => group.rows.filter((row) => !row.notice)) ?? []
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
        <div class={styles.proxy}>Proxy: {snapshot ? proxyLabel(snapshot.currentProxy) : 'Loading…'}</div>
        {error && (
          <p role="alert" class={styles.requestError}>
            {error} <button onClick={() => void request(failedMethod.current)}>Retry</button>
          </p>
        )}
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
                {networkRowsByPriority(group.rows).map((row) => (
                  <AddressRow key={row.id} row={row} />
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
              {networkRowsByPriority(group.rows).map((row) => (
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
              : 'Last run: Not checked'}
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
