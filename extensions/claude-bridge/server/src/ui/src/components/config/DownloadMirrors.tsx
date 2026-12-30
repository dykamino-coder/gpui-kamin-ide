import { FormField } from '../shared/FormField'
import { field } from '../shared/controls'
import styles from './CompactConfig.module.css'

interface Props {
  value?: string | null
  dirty: boolean
  error?: string
  onChange: (value: string | null) => void
}

export function DownloadMirrors({ value, dirty, error, onChange }: Props) {
  return (
    <>
      <h4 class={styles.sectionTitle + ' ' + styles.subTitle}>
        <i class="fa-solid fa-download" /> Download Mirrors
      </h4>
      <div class={styles.proxyForm}>
        <FormField
          id="github-releases-mirror"
          type="url"
          label="GitHub Releases"
          autoComplete="off"
          dirty={dirty}
          error={error}
          describe="github-mirror-hint"
          placeholder="https://mirror.example.org/github/"
          value={value || ''}
          onEdit={(value) => onChange(value || null)}
        />
        <p id="github-mirror-hint" class={field.hint}>
          Leave blank to download from GitHub. Use a trusted HTTPS mirror reachable from every PC without credentials or
          redirects. Applies to the next GitHub MCP installation for all users. No restart needed.
        </p>
      </div>
    </>
  )
}
