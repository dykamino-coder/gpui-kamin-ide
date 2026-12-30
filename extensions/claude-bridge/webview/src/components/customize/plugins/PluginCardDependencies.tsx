// State the action beside each unmet dependency.
import type { InstalledPluginInfo } from '@kamin/bridge-contracts/plugin-contents'
import type { JSX } from 'preact'
import styles from './PluginCard.module.css'

export function PluginCardDependencies({ dependencies }: { dependencies: InstalledPluginInfo['dependencies'] }): JSX.Element | null {
  const unresolved = dependencies.filter(d => !d.installed || !d.enabled || d.issue)
  if (unresolved.length === 0) return null
  return (
    <div class={styles.depsWarning}>
      {unresolved.map(dep => (
        <div key={dep.requested}>{dep.issue ?? <>{dep.installed ? 'Enable' : 'Install'} {dep.requested} to use this plugin.</>}</div>
      ))}
    </div>
  )
}
