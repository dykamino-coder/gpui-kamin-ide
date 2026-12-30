// Show configured state independently of any problem that still needs attention.
import type { JSX } from 'preact'
import styles from './PluginCardInfo.module.css'

interface Props {
  title: string
  version?: string
  source: string
  isInstalled: boolean
  enabled: boolean
  issue?: string
  needsDependency?: boolean
}

export function PluginCardInfo({ title, version, source, isInstalled, enabled, issue, needsDependency }: Props): JSX.Element {
  return (
    <div class={styles.header}>
      <i class="fas fa-puzzle-piece" aria-hidden="true" />
      <div class={styles.info}>
        <h3>{title}</h3>
        <div class={styles.meta}>
          {version && <span>v{version}</span>}
          {source && <span>{isInstalled ? 'from' : 'by'} {source}</span>}
        </div>
      </div>
      {isInstalled && <span class={styles.state}>
        {enabled && !issue && !needsDependency && <i class="fas fa-check" aria-hidden="true" />}{enabled ? 'Enabled' : 'Disabled'}
      </span>}
      {issue && <span class={styles.issue}><i class="fas fa-exclamation-circle" aria-hidden="true" /> {issue}</span>}
    </div>
  )
}
