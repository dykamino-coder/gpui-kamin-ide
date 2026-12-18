import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import {
  networkErrorDetail,
  networkRowsByHost,
  networkProxyLabel,
  networkRowsByPriority,
  type NetworkRow,
  type NetworkSnapshot,
} from '../../../../shared/network-check'
import { rowStatus, severity, statusIcon, statusLabel } from './network-row-status'
import { EngineIcon } from './EngineCards'
import { api } from '../../services/api-client'
import { DetailPopover } from './detail-popover'
import {
  customInputError,
  customRefusal,
  customView,
  saveCustomAddress,
  savedCustomAddress,
  type CustomState,
} from './network-custom'
import styles from './NetworkCheckModal.module.css'

const proxyLabel = networkProxyLabel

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

function AddressRow({ host, rows }: { host: string; rows: NetworkRow[] }) {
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
        class={`${styles.address} ${rows.some((row) => row.required) ? '' : styles.optional}`}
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
  const [address, setAddress] = useState(() => savedCustomAddress(globalThis.localStorage))
  const [custom, setCustom] = useState<CustomState>({ invalid: '', failed: '', snapshot: null })
  const [customRequesting, setCustomRequesting] = useState(false)
  const readCustom = async () => {
    try {
      const value = await api.getCustomNetworkCheck()
      if (alive.current) setCustom((state) => ({ ...state, failed: '', snapshot: value }))
    } catch {
      if (alive.current) setCustom((state) => ({ ...state, failed: 'Unable to read the address check. Try again.' }))
    }
  }
  const submitCustom = async () => {
    saveCustomAddress(globalThis.localStorage, address)
    const invalid = customInputError(address)
    if (invalid) {
      setCustom((state) => ({ ...state, invalid, failed: '' }))
      return
    }
    setCustomRequesting(true)
    try {
      const answer = await api.startCustomNetworkCheck(address.trim())
      if (!alive.current) return
      if (answer.ok) setCustom({ invalid: '', failed: '', snapshot: answer.snapshot })
      else setCustom((state) => ({ ...state, invalid: '', failed: '', ...customRefusal(answer.data, answer.status) }))
    } catch {
      if (alive.current)
        setCustom((state) => ({ ...state, invalid: '', failed: 'Unable to check the address. Try again.' }))
    } finally {
      if (alive.current) setCustomRequesting(false)
    }
  }
  useEffect(() => {
    void readCustom()
  }, [])
  useEffect(() => {
    if (!custom.snapshot?.running || custom.failed) return
    const timer = setTimeout(() => void readCustom(), 500)
    return () => clearTimeout(timer)
  }, [custom])
  const customState = customView(custom)
  const customRunning = customRequesting || customState.kind === 'running'
  const count = snapshot?.groups.flatMap((group) => group.rows.filter((row) => !row.notice)) ?? []
  return (
    <dialog
      ref={dialog}
      class={styles.dialog}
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
        <form
          class={styles.custom}
          aria-label="Check an address"
          onSubmit={(event) => {
            event.preventDefault()
            if (!customRunning) void submitCustom()
          }}
        >
          <label for="network-custom-address">Check an address</label>
          <div class={styles.customField}>
            <input
              id="network-custom-address"
              type="text"
              inputMode="url"
              autoComplete="off"
              spellcheck={false}
              placeholder="host, host:port or https://host/path"
              value={address}
              disabled={customRunning}
              aria-invalid={customState.kind === 'invalid'}
              aria-describedby="network-custom-message"
              onInput={(event) => {
                setAddress(event.currentTarget.value)
                if (custom.invalid) setCustom((state) => ({ ...state, invalid: '' }))
              }}
            />
            <button type="submit" class={styles.check} disabled={customRunning}>
              <i class={`fa-solid ${customRunning ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}`} />{' '}
              {customRunning ? 'Checking…' : 'Check'}
            </button>
          </div>
          <p
            id="network-custom-message"
            class={
              customState.kind === 'invalid' || customState.kind === 'failed' ? styles.customError : styles.customHint
            }
            role={customState.kind === 'invalid' || customState.kind === 'failed' ? 'alert' : 'status'}
            data-custom-state={customState.kind}
          >
            {customState.kind === 'invalid' || customState.kind === 'failed'
              ? customState.message
              : customState.kind === 'running'
                ? `${customState.done} of ${customState.total} routes checked`
                : customState.kind === 'result'
                  ? `${customState.snapshot.address} · checked through ${customState.snapshot.groups[0]!.rows.length} routes`
                  : 'Probed once through each engine route and the server route; any HTTP response means reachable.'}
          </p>
        </form>
        {custom.snapshot?.groups.map((group) => (
          <section key={group.id} class={styles.supplement} aria-labelledby="network-custom-group">
            <h3 id="network-custom-group">
              <i class="fa-solid fa-location-crosshairs" aria-hidden="true" /> {group.name}
            </h3>
            {group.rows.map((row) => (
              <AddressRow key={row.id} host={row.purpose} rows={[row]} />
            ))}
          </section>
        ))}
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
