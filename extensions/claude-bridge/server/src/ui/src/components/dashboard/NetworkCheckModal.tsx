import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  networkErrorDetail,
  networkRowsByHost,
  networkProxyLabel,
  networkRowsByPriority,
  type NetworkRow,
  type NetworkSnapshot,
} from '../../../../shared/network-check'
import { EngineIcon } from './EngineCards'
import { api } from '../../services/api-client'
import styles from './NetworkCheckModal.module.css'

const proxyLabel = networkProxyLabel

type RowStatus = 'reachable' | 'unconfirmed' | 'unavailable' | 'running' | 'queued' | 'idle'
const rowStatus = (row: NetworkRow): RowStatus =>
  row.state === 'done'
    ? row.result?.reachable
      ? row.result.serviceConfirmed === false
        ? 'unconfirmed'
        : 'reachable'
      : 'unavailable'
    : row.state
// One line per host: the worst operation decides the mark.
const severity: RowStatus[] = ['unavailable', 'running', 'queued', 'unconfirmed', 'idle', 'reachable']
const statusLabel: Record<RowStatus, string> = {
  reachable: 'Reachable',
  unconfirmed: 'Generic response; service not confirmed',
  unavailable: 'Unavailable',
  idle: 'Not checked',
  running: 'Checking',
  queued: 'Checking',
}
const statusIcon: Record<RowStatus, string> = {
  reachable: 'fa-check',
  unconfirmed: 'fa-circle-question',
  unavailable: 'fa-xmark',
  running: 'fa-spinner fa-spin',
  queued: 'fa-spinner fa-spin',
  idle: 'fa-circle',
}

function OperationDetail({ row }: { row: NetworkRow }) {
  const result = row.result
  const label = statusLabel[rowStatus(row)]
  return (
    <>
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
      {!row.notice && (
        <span>
          {row.method} {new URL(row.url).pathname} · Expected HTTP {row.expectedStatuses.join(', ')}
        </span>
      )}
    </>
  )
}

function AddressRow({ host, rows }: { host: string; rows: NetworkRow[] }) {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const tooltip = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ top: 0, left: 0 })
  const first = rows[0]
  const status = severity.find((value) => rows.some((row) => rowStatus(row) === value)) ?? 'idle'
  const label = statusLabel[status]
  const result = (rows.find((row) => row.result?.certificate) ?? first).result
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
    <div class={styles.row} data-network-row={first.id}>
      <button
        ref={button}
        class={`${styles.address} ${rows.some((row) => row.required) ? '' : styles.optional}`}
        aria-label={`${host}: ${label}`}
        aria-describedby={`${first.id}-detail`}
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
        <i class={`fa-solid ${statusIcon[status]} ${styles.status}`} data-network-status={status} aria-hidden="true" />
        <span>{host}</span>
      </button>
      <div
        ref={tooltip}
        id={`${first.id}-detail`}
        role="tooltip"
        hidden={!open}
        class={styles.tooltip}
        style={position}
      >
        {rows.map((row) => (
          <OperationDetail key={row.id} row={row} />
        ))}
        <span>
          {first.route.applies ? `Via ${first.route.address}` : 'Direct'} · {first.route.source} · TLS verification{' '}
          {first.route.tlsVerify ? 'on' : 'off'}
        </span>
        {first.route.chain && <span>{first.route.chain}</span>}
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
    return () => { alive.current = false }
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
        close()
      }}
    >
      <div class={styles.heading}>
        <h2 id="network-check-title">Network check</h2>
        <button class={styles.close} onClick={close} aria-label="Close network check">
          <i class="fa-solid fa-xmark" />
        </button>
      </div>
      <div class={styles.body}>
        <div class={styles.proxy}>Proxy: {snapshot ? proxyLabel(snapshot) : 'Loading…'}</div>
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
      <div class={styles.footer}>
        <span role="status">
          {snapshot?.running
            ? `${count.filter((row) => row.state === 'done').length} of ${count.length} checked`
            : snapshot?.finishedAt
              ? `Last run: ${new Date(snapshot.finishedAt).toLocaleString()}`
              : snapshot && 'Last run: Not checked'}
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
