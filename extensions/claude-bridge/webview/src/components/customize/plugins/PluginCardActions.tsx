import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { PluginOptionsModal } from './PluginOptionsModal'
import { showToast } from '../../../signals/toasts'
import styles from './PluginCardActions.module.css'
import type { ExtensionChange } from '@kamin/bridge-contracts/extension-item'
import { errorText, ownErrors } from '../../../lib/own-errors'
import { ENGINE_CAPABILITIES } from '@kamin/bridge-contracts/engine-capabilities'
import { engineName } from '../../../lib/engine-icon'

/** Agents of a plugin belong to the start of a chat on these engines. */
const agentsAtStart = Object.entries(ENGINE_CAPABILITIES)
  .filter(([, { extensionPickup }]) => extensionPickup.agent === 'next-start').map(([engine]) => engineName(engine))

/** When the chats that are open work with the change. */
function openChats({ item, server }: ExtensionChange): string {
  if (server.state === 'off') return server.reason ?? 'The chats do not get this change.'
  const agents = item?.contents?.agents && agentsAtStart.length
    ? ` Its agents change in ${agentsAtStart.join(' and ')} chats after "Reconnect session".` : ''
  return `Open chats take the change once they are idle.${agents}`
}

interface Props {
  name: string
  marketplace: string
  isCached: boolean
  hasOptions?: boolean
  enabled?: boolean
  uninstall: JSX.Element
  onRefresh: () => void
}

export function PluginCardActions({ name, marketplace, isCached, hasOptions, enabled, onRefresh, uninstall }: Props): JSX.Element {
  const bridge = useBridge()
  const [updating, setUpdating] = useState(false)
  const [showOptions, setShowOptions] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [outcome, setOutcome] = useState('')

  const pluginId = `${name}@${marketplace}`
  const extension = `plugin/${pluginId}`

  /** The change is made here either way; the next chat to start sends it once more. */
  function tellUnsent({ server }: ExtensionChange): boolean {
    if (server.state !== 'failed') return false
    showToast({ type: 'error', title: `${name}: the server did not take the change`, message: server.reason ?? 'It is sent once more when a chat starts.' })
    return true
  }

  async function handleCache(): Promise<void> {
    setUpdating(true)
    setOutcome('')
    try {
      const change = await ownErrors(bridge).updateExtension(extension)
      tellUnsent(change)
      const version = change.item?.version
      setOutcome(change.unchanged ? `This is the latest version${version ? `, ${version}` : ''}.` : version ? `Updated: ${version}.` : 'Updated.')
      await onRefresh()
    } catch (err) {
      showToast({ type: 'error', title: `${name} was not updated`, message: errorText(err) })
    } finally {
      setUpdating(false)
    }
  }

  async function handleToggle(): Promise<void> {
    setToggling(true)
    setOutcome('')
    try {
      const change = await (enabled ? ownErrors(bridge).disableExtension(extension) : ownErrors(bridge).enableExtension(extension))
      if (!tellUnsent(change)) setOutcome(openChats(change))
      await onRefresh()
    } catch (err) {
      showToast({ type: 'error', title: name, message: errorText(err) })
    } finally {
      setToggling(false)
    }
  }

  return (
    <>
      <div class={styles.actions}>
        <Button size="compact" variant={isCached ? 'secondary' : 'primary'} onClick={handleCache} disabled={updating}
          title={isCached ? 'Check for updates and install the latest version' : 'Download the plugin files to the local cache'}>
          {updating ? 'Updating…' : isCached ? 'Update' : 'Cache'}
        </Button>
        {enabled !== undefined && <Button size="compact" onClick={handleToggle} disabled={toggling}>
          {enabled ? 'Disable' : 'Enable'}
        </Button>}
        <div class={styles.settings}>
          {isCached && hasOptions && (
            <Button size="icon" icon="fa-cog" aria-label="Configure plugin options"
              onClick={() => setShowOptions(true)} title="Configure plugin options" />
          )}
        </div>
        {uninstall}
      </div>
      {outcome && <div class={styles.outcome} role="status">{outcome}</div>}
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
