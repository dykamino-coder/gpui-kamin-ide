import type { InstalledPluginInfo } from '@kamin/bridge-contracts/plugin-contents'
import type { JSX } from 'preact'
import type { PluginContentCounts } from '@kamin/bridge-contracts/types'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { prettifyPluginName } from '../../../utils/prettify-plugin-name'
import { showToast } from '../../../signals/toasts'
import { isBrowserHost } from '../../../lib/webview-api'
import { openFolder } from '../../../lib/open-outside'
import { AddressLine } from '../shared/AddressLine'
import { Button } from '../../ui/Button'
import { PluginCardInfo } from './PluginCardInfo'
import { PluginBadges } from './PluginBadges'
import { PluginCardActions } from './PluginCardActions'
import { PluginContentsPreview } from './PluginContentsPreview'
import { PluginInstallError, PluginUnavailableNote } from './PluginCardCloneError'
import { PluginCardSubPlugins } from './PluginCardSubPlugins'
import { PluginCardDependencies } from './PluginCardDependencies'
import styles from './PluginCard.module.css'
import { errorText, ownErrors } from '../../../lib/own-errors'

type Counts = Partial<PluginContentCounts>

interface Props {
  iconKey?: string
  name: string
  version?: string
  description?: string
  marketplace: string
  /** Without credentials; empty when it is not known. */
  marketplaceAddress?: string
  author?: string
  isCached?: boolean
  isInstalled?: boolean
  enabled?: boolean
  hasOptions?: boolean
  installPath?: string
  pluginPath?: string
  counts?: Counts
  dependencies?: InstalledPluginInfo['dependencies']
  /** True when marketplace.json declares the plugin source as a git URL —
   *  the Update button then downloads the declared commit before
   *  refreshing the installed cache. */
  /** The files come from a repository and are not here yet: they are
   *  downloaded by Install, or by the preview. */
  isDownloaded?: boolean
  /** The plugin cannot be installed: the marketplace does not ship its files
   *  or gives it a source Bridge cannot read. Retry is pointless. */
  cloneFailed?: boolean
  cloneError?: string
  declaredSourcePath?: string
  onRefresh: () => void
  onOpenAsMarketplace?: (marketplaceName: string) => void
}


export function PluginCard({
  name,
  iconKey,
  version,
  description,
  marketplace,
  marketplaceAddress,
  author,
  isCached = false,
  isInstalled = false,
  enabled,
  hasOptions,
  installPath,
  pluginPath,
  counts,
  dependencies,
  isDownloaded = true,
  cloneFailed = false,
  cloneError,
  declaredSourcePath,
  onRefresh,
  onOpenAsMarketplace,
}: Props): JSX.Element {
  const bridge = useBridge()
  const [installing, setInstalling] = useState(false)
  const [uninstalling, setUninstalling] = useState(false)
  const [confirmUninstall, setConfirmUninstall] = useState(false)
  const [installError, setInstallError] = useState<string | null>(null)

  const [downloadedIcon, setDownloadedIcon] = useState<string>()
  const previewDir = pluginPath || installPath
  const hasPreview = counts?.skills || counts?.agents || counts?.commands || counts?.mcpServers || counts?.hooks
  const displayName = prettifyPluginName(name)
  const authorDisplay = author || marketplace
  const isBrokenMarketplace = counts?.isBrokenMarketplace === true

  async function handleInstall(): Promise<void> {
    setInstalling(true)
    try {
      await ownErrors(bridge).installPlugin(name, marketplace, pluginPath || '')
      setInstallError(null)
      onRefresh()
    } catch (error) {
      setInstallError(errorText(error))
    }
    setInstalling(false)
  }

  function handleUninstall(): void {
    if (!confirmUninstall) {
      setConfirmUninstall(true)
      setTimeout(() => setConfirmUninstall(false), 3000)
      return
    }
    setConfirmUninstall(false)
    setUninstalling(true)
    ownErrors(bridge).uninstallPlugin(name, marketplace)
      .then(() => { onRefresh() })
      // A plugin another enabled one needs is refused: say which.
      .catch((err) => showToast({ type: 'error', title: `${displayName} was not uninstalled`, message: errorText(err) }))
      .finally(() => { setUninstalling(false) })
  }

  const uninstall = (
    <Button size="compact" variant={confirmUninstall ? 'danger' : 'ghost'} class={styles.remove}
      onClick={handleUninstall} disabled={uninstalling}
      title={confirmUninstall ? 'Click again to uninstall ' + displayName : 'Uninstall ' + displayName}>
      {uninstalling ? 'Removing…' : confirmUninstall ? 'Confirm?' : 'Uninstall'}
    </Button>
  )

  return (
    <div class={styles.slot} data-plugin-slot=""><div class={styles.card}>
      <PluginCardInfo iconKey={iconKey || (isDownloaded ? undefined : downloadedIcon)} title={displayName} version={version} enabled={enabled} isInstalled={isInstalled}
        source={authorDisplay} needsDependency={dependencies?.some(dep => !dep.installed || !dep.enabled || !!dep.issue)}
        issue={cloneFailed ? 'Files unavailable' : isBrokenMarketplace ? 'This is a marketplace of plugins'
          : isInstalled && !isCached ? 'Plugin files are not cached locally' : undefined} />
      {dependencies && dependencies.length > 0 && (
        <PluginCardDependencies dependencies={dependencies} />
      )}
      {description && <div class={styles.desc} title={description}>{description}</div>}
      {(isInstalled && installPath || marketplaceAddress) && <div>
        {isInstalled && installPath && <AddressLine icon="fa-folder" label="Plugin folder" value={installPath}
          onOpen={isBrowserHost() ? undefined : () => void openFolder(bridge, installPath)} />}
        {marketplaceAddress && <AddressLine icon="fa-store" label="Marketplace address" value={marketplaceAddress} />}
      </div>}
      {isBrokenMarketplace && (
        <PluginCardSubPlugins
          installPath={installPath}
          pluginPath={pluginPath}
          subPluginTotal={counts?.subPluginTotal}
          subPluginInstalled={counts?.subPluginInstalled}
          PluginCardComponent={PluginCard}
          onParentRefresh={onRefresh}
        />
      )}
      {cloneFailed && <PluginUnavailableNote declaredSourcePath={declaredSourcePath} reason={cloneError} />}
      {installError && <PluginInstallError error={installError} retrying={installing} onRetry={handleInstall} />}
      {!cloneFailed && !isBrokenMarketplace && <PluginBadges counts={counts} />}
      {!cloneFailed && !isBrokenMarketplace && (isDownloaded ? previewDir && hasPreview : true) ? (
        <PluginContentsPreview onIcon={setDownloadedIcon} key={previewDir || name} dir={previewDir || ''} name={name} marketplace={marketplace} />
      ) : null}
      {!isInstalled ? (
        <div class={styles.footer}>
          <Button size="compact" variant="primary" onClick={handleInstall} disabled={installing || cloneFailed}
            title={cloneFailed ? 'The files of this plugin are not available' : undefined}>
            {installing ? 'Installing…' : 'Install'}
          </Button>
        </div>
      ) : isBrokenMarketplace ? (
        <div class={styles.footer}>
          {onOpenAsMarketplace && counts?.nestedMarketplaceRegistered && counts.nestedMarketplaceName && (
            <Button size="compact" onClick={() => onOpenAsMarketplace(counts.nestedMarketplaceName!)}>Open as marketplace</Button>
          )}
          {uninstall}
        </div>
      ) : (
        <PluginCardActions name={name} marketplace={marketplace} isCached={isCached} enabled={enabled} hasOptions={hasOptions}
          onRefresh={onRefresh} uninstall={uninstall} />
      )}
    </div></div>
  )
}
