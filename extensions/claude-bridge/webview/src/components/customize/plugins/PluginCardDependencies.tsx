// State the action beside each unmet dependency.
import type { JSX } from 'preact'
import styles from './PluginCard.module.css'

interface Dependency {
  name: string
  requested: string
  installed: boolean
  enabled: boolean
}

export function PluginCardDependencies({ dependencies }: { dependencies: Dependency[] }): JSX.Element | null {
  const unresolved = dependencies.filter(d => !d.installed || !d.enabled)
  if (unresolved.length === 0) return null
  return (
    <div class={styles.depsWarning}>
      {unresolved.map(dep => (
        <div key={dep.requested}>{dep.installed ? 'Enable' : 'Install'} {dep.requested} to use this plugin.</div>
      ))}
    </div>
  )
}
