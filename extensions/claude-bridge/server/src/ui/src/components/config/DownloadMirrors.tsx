import styles from './CompactConfig.module.css'

interface Props {
  value?: string | null
  dirty: boolean
  onChange: (value: string | null) => void
}

export function DownloadMirrors({ value, dirty, onChange }: Props) {
  return (
    <>
      <h4 class={styles.sectionTitle + ' ' + styles.subTitle}>
        <i class="fa-solid fa-download" /> Download Mirrors
      </h4>
      <div class={styles.proxyForm}>
        <div class={styles.proxyField}>
          <label class={styles.proxyLabel} for="github-releases-mirror">
            GitHub Releases
          </label>
          <input
            id="github-releases-mirror"
            class={styles.proxyInput + (dirty ? ' ' + styles.dirty : '')}
            type="url"
            autoComplete="off"
            aria-describedby="github-mirror-hint"
            placeholder="https://mirror.example.org/github/"
            value={value || ''}
            onInput={(e) => onChange(e.currentTarget.value || null)}
          />
        </div>
        <p id="github-mirror-hint" class={styles.proxyHint}>
          Leave blank to download from GitHub. Use a trusted HTTPS mirror reachable from every PC without credentials or
          redirects. Applies to the next GitHub MCP installation for all users. No restart needed.
        </p>
      </div>
    </>
  )
}
