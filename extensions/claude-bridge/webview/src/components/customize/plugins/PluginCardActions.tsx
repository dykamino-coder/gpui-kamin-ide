import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { PluginOptionsModal } from './PluginOptionsModal'
import { showToast } from '../../../signals/toasts'
import styles from './PluginCardActions.module.css'
import type { ExtensionChange } from '@kamin/bridge-contracts/extension-item'
import { errorText, ownErrors } from '../../../lib/own-errors'

interface Props {
  name: string
  marketplace: string
  isCached: boolean
  enabled: boolean
  onRefresh: () => void
}

export function PluginCardActions({ name, marketplace, isCached, enabled, onRefresh }: Props): JSX.Element {
  const bridge = useBridge()
  const [updating, setUpdating] = useState(false)
  const [hasUserConfig, setHasUserConfig] = useState(false)
  const [showOptions, setShowOptions] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [restartNotice, setRestartNotice] = useState(false)
  const [updated, setUpdated] = useState('')

  const pluginId = `${name}@${marketplace}`
  const extension = `plugin/${pluginId}`

  /** The change is made here either way; the next chat to start sends it once more. */
  function tellUnsent({ server }: ExtensionChange): boolean {
    if (server.state !== 'failed') return false
    showToast({ type: 'error', title: `${name}: the server did not take the change`, message: server.reason ?? 'It is sent once more when a chat starts.' })
    return true
  }

  // Peek at the manifest once per card — if it declares userConfig, show a
  // Configure button. The heavy work (reading schema, showing modal) happens
  // only when user clicks. One lightweight IPC call per card.
  useEffect(() => {
    if (!isCached) return
    // Channel may be unimplemented (resolves null) — guard the destructure so
    // it doesn't TypeError, and only show the config button when a schema came.
    bridge.getPluginOptionsSchema(pluginId).then((r) => {
      const schema = (r as { schema?: Record<string, unknown> } | null)?.schema
      setHasUserConfig(!!schema && Object.keys(schema).length > 0)
    }).catch(() => { /* no schema, no button */ })
  }, [pluginId, isCached])

  async function handleCache(): Promise<void> {
    setUpdating(true)
    setUpdated('')
    try {
      const change = await ownErrors(bridge).updateExtension(extension)
      tellUnsent(change)
      const version = change.item?.version
      setUpdated(change.unchanged ? `This is the latest version${version ? `, ${version}` : ''}.` : version ? `Updated: ${version}.` : 'Updated.')
      onRefresh()
    } catch (err) {
      showToast({ type: 'error', title: `${name} was not updated`, message: errorText(err) })
    } finally {
      setUpdating(false)
    }
  }

  async function handleToggle(): Promise<void> {
    setToggling(true)
    try {
      const change = await (enabled ? ownErrors(bridge).disableExtension(extension) : ownErrors(bridge).enableExtension(extension))
      setRestartNotice(true)
      if (!tellUnsent(change)) showToast({
        type: 'info',
        title: `${name}: restart required`,
        message: 'Existing chats can still use the previous plugin commands and hooks. Close and reopen those chats to apply the change.',
        duration: 12_000,
      })
      onRefresh()
    } catch (err) {
      showToast({ type: 'error', title: name, message: errorText(err) })
    } finally {
      setToggling(false)
    }
  }

  return (
    <>
      <div class={styles.actions}>
        <button class={styles.btn} onClick={handleToggle} disabled={toggling} title="Restart the session after changing plugin state">
          <i class={`fas ${enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`} /> {enabled ? 'Enabled' : 'Disabled'}
        </button>
        <button class={`${styles.btn} ${styles.cacheBtn}`} onClick={handleCache} disabled={updating}>
          {updating ? <><i class="fas fa-spinner fa-spin" /> Updating…</> : isCached ? <><i class="fas fa-sync-alt" /> Update</> : <><i class="fas fa-download" /> Cache</>}
        </button>
        {hasUserConfig && (
          <button class={styles.btn} onClick={() => setShowOptions(true)} title="Configure plugin options">
            <i class="fas fa-cog" /> Configure
          </button>
        )}
      </div>
      <div class={styles.outcome} role="status">{updated}</div>
      {restartNotice && (
        <div style="margin-top:6px;color:var(--accent-yellow);font-size:var(--fs-xs);line-height:var(--lh-base)">
          Existing chats still have the previous plugin commands and hooks. Close and reopen them to apply this change.
        </div>
      )}
      {showOptions && (
        <PluginOptionsModal
          pluginId={pluginId}
          pluginName={name}
          onClose={() => setShowOptions(false)}
          onSaved={onRefresh}
        />
      )}
    </>
  )
}
