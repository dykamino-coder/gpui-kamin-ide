import type { JSX } from 'preact'
import type { PluginContentCounts } from '@kamin/bridge-contracts/types'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { prettifyPluginName } from '../../../utils/prettify-plugin-name'
import { showToast } from '../../../signals/toasts'
import { isBrowserHost } from '../../../lib/webview-api'
import { openFolder } from '../../../lib/open-outside'
import { AddressLine } from '../shared/AddressLine'
import { PluginCardHeader } from './PluginCardHeader'
import { PluginCardInfo } from './PluginCardInfo'
import { PluginBadges } from './PluginBadges'
import { PluginCardActions } from './PluginCardActions'
import { PluginContentsPreview } from './PluginContentsPreview'
import { PluginInstallError, PluginUnavailableNote } from './PluginCardCloneError'
import { PluginCardSubPlugins } from './PluginCardSubPlugins'
import { PluginCardBrokenActions } from './PluginCardBrokenActions'
import { PluginCardDependencies } from './PluginCardDependencies'
import styles from './PluginCard.module.css'

type Counts = Partial<PluginContentCounts>

interface Dependency {
  name: string
  requested: string
  installed: boolean
  enabled: boolean
}

interface Props {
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
  installPath?: string
  pluginPath?: string
  counts?: Counts
  dependencies?: Dependency[]
  /** True when marketplace.json declares the plugin source as a git URL —
   *  the Update button then downloads the declared commit before
   *  refreshing the installed cache. */
  isRemoteSource?: boolean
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

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

export function PluginCard({
  name,
  version,
  description,
  marketplace,
  marketplaceAddress,
  author,
  isCached = false,
  isInstalled = false,
  enabled = true,
  installPath,
  pluginPath,
  counts,
  dependencies,
  isRemoteSource = false,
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

  const previewDir = pluginPath || installPath
  const hasPreview = counts?.skills || counts?.agents || counts?.commands || counts?.mcpServers || counts?.hooks
  const displayName = prettifyPluginName(name)
  const authorDisplay = author || marketplace
  const isBrokenMarketplace = counts?.isBrokenMarketplace === true
  const iconColor = cloneFailed || isBrokenMarketplace
    ? 'var(--accent-red)'
    : !enabled
      ? 'var(--text-disabled)'
      : isInstalled ? (isCached ? 'var(--accent-green)' : 'var(--accent-yellow)') : 'var(--accent-primary)'

  async function handleInstall(): Promise<void> {
    setInstalling(true)
    try {
      await bridge.installPlugin(name, marketplace, pluginPath || '')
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
    bridge.uninstallPlugin(name, marketplace)
      .then(() => { onRefresh() })
      // A plugin another enabled one needs is refused: say which.
      .catch((err) => showToast({ type: 'error', title: `${displayName} was not uninstalled`, message: errorText(err) }))
      .finally(() => { setUninstalling(false) })
  }

  return (
    <div class={`${styles.card}${enabled ? '' : ` ${styles.off}`}`}>
      <PluginCardHeader
        iconColor={iconColor}
        isInstalled={isInstalled}
        name={name}
        marketplace={marketplace}
        pluginPath={pluginPath}
        onInstall={handleInstall}
        onUninstall={handleUninstall}
        installing={installing}
        uninstalling={uninstalling}
        confirmUninstall={confirmUninstall}
        installDisabled={cloneFailed}
        installDisabledReason={cloneFailed ? 'The files of this plugin are not available' : undefined}
      />
      <PluginCardInfo
        title={displayName}
        version={version}
        isInstalled={isInstalled}
        isCached={isCached}
        enabled={enabled}
      />
      <div class={styles.author}>{isInstalled ? 'from' : 'by'} {authorDisplay}</div>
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
      {description && <div class={styles.desc}>{description}</div>}
      {cloneFailed && <PluginUnavailableNote declaredSourcePath={declaredSourcePath} reason={cloneError} />}
      {installError && <PluginInstallError error={installError} retrying={installing} onRetry={handleInstall} />}
      {!cloneFailed && !isBrokenMarketplace && <PluginBadges counts={counts} />}
      {!cloneFailed && !isBrokenMarketplace && (isDownloaded ? previewDir && hasPreview : true) ? (
        <PluginContentsPreview key={previewDir || name} dir={previewDir || ''} name={name} marketplace={marketplace} />
      ) : null}
      {dependencies && dependencies.length > 0 && (
        <PluginCardDependencies dependencies={dependencies} />
      )}
      {isInstalled && isBrokenMarketplace && (
        <PluginCardBrokenActions
          marketplace={marketplace}
          uninstalling={uninstalling}
          confirmUninstall={confirmUninstall}
          onUninstall={handleUninstall}
          onOpenAsMarketplace={onOpenAsMarketplace}
        />
      )}
      {isInstalled && !isBrokenMarketplace && (
        <PluginCardActions
          name={name}
          marketplace={marketplace}
          isCached={isCached}
          isRemoteSource={isRemoteSource}
          enabled={enabled}
          onRefresh={onRefresh}
        />
      )}
    </div>
  )
}
