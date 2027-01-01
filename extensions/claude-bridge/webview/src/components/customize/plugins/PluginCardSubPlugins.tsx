// A plugin can be a marketplace itself (.claude-plugin/marketplace.json and no
// plugin.json). Its card opens into the plugins inside, read when it is opened.

import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { MarketplacePlugin } from '@kamin/bridge-contracts/types'
import { useBridge } from '../../../hooks/useBridge'
import styles from './PluginCard.module.css'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { plural } from '@kamin/bridge-contracts/number-format'

type SubPlugin = Pick<MarketplacePlugin, 'name' | 'iconKey' | 'version' | 'description' | 'marketplace' | 'author' | 'isCached' | 'isInstalled' | 'installPath' | 'pluginPath' | 'counts' | 'isRemoteSource' | 'enabled' | 'dependencies' | 'hasOptions'>

interface Props {
  installPath?: string
  pluginPath?: string
  subPluginTotal?: number
  subPluginInstalled?: number
  /** Card constructor — passed to break the circular import (PluginCard
   *  imports this, this imports PluginCard would loop). */
  PluginCardComponent: (p: SubPlugin & { onRefresh: () => void }) => JSX.Element
  onParentRefresh: () => void
}

export function PluginCardSubPlugins({
  installPath, pluginPath, subPluginTotal, subPluginInstalled = 0,
  PluginCardComponent, onParentRefresh,
}: Props): JSX.Element {
  const bridge = useBridge()
  const [subPlugins, setSubPlugins] = useState<SubPlugin[] | null>(null)
  const [subExpanded, setSubExpanded] = useState(false)
  const [subLoading, setSubLoading] = useState(false)
  const [subFailure, setSubFailure] = useState('')

  async function loadChildren(): Promise<void> {
    setSubLoading(true)
    setSubFailure('')
    try {
      const list = await ownErrors(bridge).browseNestedMarketplace?.(installPath || pluginPath || '')
      setSubPlugins(Array.isArray(list) ? list : [])
    } catch (error) {
      setSubPlugins(null)
      setSubFailure(errorText(error))
    } finally { setSubLoading(false) }
  }

  async function handleToggle(): Promise<void> {
    if (subExpanded) { setSubExpanded(false); return }
    if (installPath || pluginPath) await loadChildren()
    setSubExpanded(true)
  }

  async function handleChildRefresh(): Promise<void> {
    await loadChildren()
    await onParentRefresh()
  }

  const label = subPluginTotal === undefined
    ? 'View sub-plugins'
    : `${plural(subPluginTotal, 'sub-plugin')} · ${subPluginInstalled} installed`

  return (
    <>
      <Button variant="ghost"
        class={styles.subMarketplaceToggle}
        disabled={subLoading}
        onClick={handleToggle}
        aria-expanded={subExpanded}
      >
        <i class={`fas ${subExpanded ? 'fa-chevron-down' : 'fa-chevron-right'}`} style="margin-right:8px;width:10px" />
        <i class="fas fa-store" style="margin-right:8px;opacity:0.7" />
        <span>{label}</span>
        {subLoading && <i class="fas fa-spinner fa-spin" style="margin-left:auto" />}
      </Button>
      {subExpanded && (
        <div class={styles.subPluginsPanel}>
          {subFailure && <div class={styles.placeholder} role="alert">Could not read the sub-plugins: {subFailure}</div>}
          {subPlugins === null && !subLoading && !subFailure && (
            <div class={styles.placeholder}>No sub-plugins discovered</div>
          )}
          {subPlugins && subPlugins.length === 0 && (
            <div class={styles.placeholder}>Nested marketplace.json is empty</div>
          )}
          {subPlugins && subPlugins.map((sp) => (
            <PluginCardComponent
              key={`${sp.marketplace}/${sp.name}`}
              name={sp.name} iconKey={sp.iconKey}
              version={sp.version}
              description={sp.description}
              marketplace={sp.marketplace}
              author={sp.author}
              isCached={sp.isCached}
              isInstalled={sp.isInstalled} enabled={sp.enabled}
              hasOptions={sp.hasOptions} dependencies={sp.dependencies}
              installPath={sp.installPath}
              pluginPath={sp.pluginPath}
              counts={sp.counts}
              onRefresh={handleChildRefresh}
            />
          ))}
        </div>
      )}
    </>
  )
}
