import { FormField } from '../shared/FormField'
import { action, field } from '../shared/controls'
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { Signal } from '@preact/signals'
import { api, type CaCertificateInfo } from '../../services/api-client'
import { createRequestOwner } from '../../utils/latest-request'
import styles from './CompactConfig.module.css'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** The corporate CA: upload a file or paste its text; shows what is stored and why a file is refused. */
export function CaCertificateField({
  caCert,
  busy,
  onStart,
  onStored,
  onClear,
}: {
  caCert: string | null
  busy: Signal<boolean>
  onStart: () => void
  onStored: (path: string | null, warning?: string) => void
  onClear: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [pasting, setPasting] = useState(false)
  const saving = busy.value
  const reads = useMemo(createRequestOwner, [])
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [certificates, setCertificates] = useState<CaCertificateInfo[]>([])

  useLayoutEffect(() => {
    const token = reads.begin()
    setCertificates([])
    setError(null)
    if (!caCert) return
    api
      .getCaCertInfo()
      .then((info) => {
        if (!reads.isCurrent(token)) return
        if (info.path !== caCert) return setError('Certificate changed. Reload to review the new settings.')
        setCertificates(info.certificates)
        setError(info.error ?? null)
      })
      .catch((failure) => {
        if (reads.isCurrent(token)) setError(`The certificate was not read: ${errorText(failure)}`)
      })
  }, [caCert])

  async function store(input: File | string) {
    if (busy.value) return
    busy.value = true
    onStart()
    reads.begin() // A pasted replacement can have exactly the same path.
    setError(null)
    try {
      const result = await api.uploadCaCert(input)
      setCertificates(result.certificates)
      setPasting(false)
      setText('')
      onStored(result.caCert)
    } catch (failure) {
      setCertificates([])
      const warning = `Certificate save not confirmed. ${errorText(failure)}`
      const current = await api.getCaCertInfo().catch(() => null)
      if (!current) setError(`${warning} Reload to check the current settings.`)
      else if (current.path !== caCert) onStored(current.path, warning)
      else {
        setCertificates(current.certificates)
        setError(warning)
      }
    } finally {
      busy.value = false
    }
  }

  return (
    <div class={field.field} role="group" aria-labelledby="ca-label" aria-busy={saving}>
      <span id="ca-label" class={field.label}>
        CA Certificate
      </span>
      <div class={styles.certRow}>
        <code class={styles.certPath} title={caCert || ''}>
          {caCert || 'Not set'}
        </code>
        <button type="button" disabled={saving} class={action.compact} onClick={() => fileRef.current?.click()}>
          <i class="fa-solid fa-upload" aria-hidden="true" /> Upload
        </button>
        <button
          type="button"
          disabled={saving}
          class={action.compact}
          aria-expanded={pasting}
          onClick={() => setPasting(!pasting)}
        >
          <i class="fa-solid fa-paste" aria-hidden="true" /> Paste
        </button>
        {caCert && (
          <button
            type="button"
            disabled={saving}
            class={action.deleteIcon}
            aria-label="Clear CA certificate"
            onClick={onClear}
          >
            <i class="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        )}
        <input
          ref={fileRef}
          id="ca-upload"
          aria-labelledby="ca-label"
          disabled={saving}
          type="file"
          accept=".crt,.pem,.cer,.cert,.der"
          style={{ display: 'none' }}
          onChange={(e) => {
            const input = e.target as HTMLInputElement
            const file = input.files?.[0]
            input.value = ''
            if (file) void store(file)
          }}
        />
      </div>
      {pasting && (
        <div class={styles.certPaste}>
          <FormField
            id="ca-paste"
            label="CA certificate text"
            type="textarea"
            rows={6}
            value={text}
            onEdit={setText}
            autoFocus
            disabled={saving}
            placeholder="-----BEGIN CERTIFICATE-----"
            describe={error ? 'ca-error' : undefined}
          />
          <button
            class={action.compact}
            type="button"
            disabled={saving || !text.trim()}
            onClick={() => void store(text)}
          >
            {saving ? 'Saving...' : 'Save certificate'}
          </button>
        </div>
      )}
      {error && (
        <p class={field.error} id="ca-error" role="alert">
          {error}
        </p>
      )}
      {certificates.map((cert) => (
        <p key={cert.fingerprint} class={field.hint}>
          {cert.subject} · issued by {cert.issuer} · expires {cert.validTo}
        </p>
      ))}
    </div>
  )
}
