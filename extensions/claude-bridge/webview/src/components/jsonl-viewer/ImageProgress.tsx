import { generatingImages } from '../../signals/image-generation'
import styles from './ImageProgress.module.css'

export function ImageProgress({ tabId }: { tabId: string | null | undefined }) {
  if (!tabId || !generatingImages.value.has(tabId)) return null
  return (
    <div class={styles.status} role="status">
      <svg viewBox="0 0 96 68" width="96" height="68" aria-hidden="true">
        <rect width="96" height="68" rx="12" fill="currentColor" opacity=".1" />
        <circle cx="65" cy="22" r="9" fill="var(--accent-orange)" />
        <path d="M0 49 24 23Q28 19 32 23L74 68H12Q0 68 0 56Z" fill="currentColor" opacity=".36" />
        <path d="M0 55 14 44Q18 41 23 44L39 55 72 34Q76 31 81 34L96 45V56Q96 68 84 68H12Q0 68 0 56Z" fill="currentColor" opacity=".64" />
        <path class={styles.glint} d="M0 0H20L0 68H-20Z" fill="white" />
      </svg>
      <span>Generating image…</span>
    </div>
  )
}
