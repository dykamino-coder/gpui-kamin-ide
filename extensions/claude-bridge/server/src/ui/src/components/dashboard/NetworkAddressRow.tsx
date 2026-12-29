import { action } from '../shared/controls'
import { useEffect, useRef, useState } from 'preact/hooks'
import { networkErrorDetail, type NetworkRow } from '../../../../shared/network-check'
import { rowStatus, severity, statusIcon, statusLabel } from './network-row-status'
import { DetailPopover } from './detail-popover'
import styles from './NetworkCheckModal.module.css'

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
          {row.method} {new URL(row.url).pathname} ·{' '}
          {row.anyResponse ? 'Any HTTP response' : `Expected HTTP ${row.expectedStatuses.join(', ')}`}
        </span>
      )}
    </>
  )
}

export function AddressRow({ host, rows }: { host: string; rows: NetworkRow[] }) {
  const [open, setOpen] = useState(false)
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
  const inside = (node: EventTarget | null) =>
    node instanceof Node && (!!button.current?.contains(node) || !!tooltip.current?.contains(node))
  const [popover] = useState(
    () =>
      new DetailPopover(setOpen, () =>
        [button.current, tooltip.current].some(
          (element) => !!element && (element.matches(':hover') || element.contains(document.activeElement)),
        ),
      ),
  )
  useEffect(() => () => popover.dispose(), [])
  const blur = (event: FocusEvent) => {
    if (!inside(event.relatedTarget)) popover.blur()
  }
  return (
    <div
      class={styles.row}
      data-network-row={first.id}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        // Escape closes the details first; the dialog closes on the next Escape.
        event.preventDefault()
        event.stopPropagation()
        popover.escape()
        button.current?.focus()
      }}
    >
      <button
        ref={button}
        class={`${action.bare} ${styles.address} ${rows.some((row) => row.required) ? '' : styles.optional}`}
        aria-label={`${host}: ${label}`}
        aria-describedby={`${first.id}-detail`}
        aria-expanded={open}
        onMouseEnter={() => popover.enter()}
        onMouseLeave={() => popover.leave()}
        onFocus={() => popover.enter()}
        onBlur={blur}
        onClick={() => popover.click()}
      >
        <i class={`fa-solid ${statusIcon[status]} ${styles.status}`} data-network-status={status} aria-hidden="true" />
        <span>{host}</span>
      </button>
      <div
        ref={tooltip}
        id={`${first.id}-detail`}
        role="tooltip"
        tabIndex={0}
        hidden={!open}
        class={styles.tooltip}
        style={position}
        onMouseEnter={() => popover.enter()}
        onMouseLeave={() => popover.leave()}
        onFocus={() => popover.enter()}
        onBlur={blur}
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
