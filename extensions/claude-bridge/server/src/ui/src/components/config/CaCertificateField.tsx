import { useEffect, useRef, useState } from 'preact/hooks'
import { api, type CaCertificateInfo, type ProxySettings } from '../../services/api-client'
import { messageOf } from '../../utils/formatters'
import styles from './CompactConfig.module.css'

/** The corporate CA: upload a file or paste its text; shows what is stored and why a file is refused. */
export function CaCertificateField({
  caCert,
  onStored,
  onClear,
}: {
  caCert: string | null
  onStored: (settings: ProxySettings) => void
  onClear: () => void
}) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [pasting, setPasting] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [certificates, setCertificates] = useState<CaCertificateInfo[]>([])

  useEffect(() => {
    if (!caCert) return setCertificates([])
    api
      .getCaCertInfo()
      .then((info) => {
        setCertificates(info.certificates)
        setError(info.error ?? null)
      })
      .catch((failure) => setError(`The certificate was not read: ${messageOf(failure)}`))
  }, [caCert])

  async function store(input: File | string) {
    setError(null)
    try {
      const result = await api.uploadCaCert(input)
      setCertificates(result.certificates)
      setPasting(false)
      setText('')
      onStored(result)
    } catch (failure) {
      setError(messageOf(failure))
    }
  }

  return (
    <div class={styles.proxyField}>
      <label class={styles.proxyLabel}>CA Certificate</label>
      <div class={styles.certRow}>
        <code class={styles.certPath} title={caCert || ''}>
          {caCert || 'Not set'}
        </code>
        <button class={styles.certUploadBtn} onClick={() => fileRef.current?.click()}>
          <i class="fa-solid fa-upload" aria-hidden="true" /> Upload
        </button>
        <button class={styles.certUploadBtn} aria-expanded={pasting} onClick={() => setPasting(!pasting)}>
          <i class="fa-solid fa-paste" aria-hidden="true" /> Paste
        </button>
        {caCert && (
          <button class={styles.certClearBtn} aria-label="Clear CA certificate" onClick={onClear}>
            <i class="fa-solid fa-xmark" aria-hidden="true" />
          </button>
        )}
        <input
          ref={fileRef}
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
          <textarea
            class={styles.proxyInput}
            rows={6}
            aria-label="CA certificate text"
            placeholder="-----BEGIN CERTIFICATE-----"
            value={text}
            onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
          />
          <button class={styles.certUploadBtn} disabled={!text.trim()} onClick={() => void store(text)}>
            Save certificate
          </button>
        </div>
      )}
      {error && (
        <p class={styles.certError} role="alert">
          {error}
        </p>
      )}
      {certificates.map((cert) => (
        <p key={cert.fingerprint} class={styles.proxyHint}>
          {cert.subject} · issued by {cert.issuer} · expires {cert.validTo}
        </p>
      ))}
    </div>
  )
}
