import { action, field } from '../shared/controls'
import { useEffect, useRef, useState } from 'preact/hooks'
import { api } from '../../services/api-client'
import { AddressRow } from './NetworkAddressRow'
import {
  customInputError,
  customRefusal,
  customView,
  saveCustomAddress,
  savedCustomAddress,
  type CustomState,
} from './network-custom'
import styles from './NetworkCheckModal.module.css'

/** Check any address: one run through every route, shown as its own group. */
export function NetworkCustomAddress() {
  const alive = useRef(true)
  useEffect(
    () => () => {
      alive.current = false
    },
    [],
  )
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
  return (
    <>
      <form
        class={`${field.field} ${styles.custom}`}
        aria-label="Check an address"
        onSubmit={(event) => {
          event.preventDefault()
          if (!customRunning) void submitCustom()
        }}
      >
        <label class={field.label} for="network-custom-address">
          Check an address
        </label>
        <div class={styles.customField}>
          <input
            id="network-custom-address"
            class={`${field.input} ${field.compact}`}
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
          <button type="submit" class={action.primary} disabled={customRunning}>
            <i class={`fa-solid ${customRunning ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}`} />{' '}
            {customRunning ? 'Checking…' : 'Check'}
          </button>
        </div>
        <p
          id="network-custom-message"
          class={customState.kind === 'invalid' || customState.kind === 'failed' ? field.error : field.hint}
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
        <section
          key={group.id}
          class={`${styles.supplement} ${styles.customGroup}`}
          aria-labelledby="network-custom-group"
        >
          <h3 id="network-custom-group">
            <i class="fa-solid fa-location-crosshairs" aria-hidden="true" /> {group.name}
          </h3>
          {group.rows.map((row) => (
            <AddressRow key={row.id} host={row.purpose} rows={[row]} />
          ))}
        </section>
      ))}
    </>
  )
}
