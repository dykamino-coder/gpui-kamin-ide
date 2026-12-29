import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useState, useEffect } from 'preact/hooks'
import { usePluginFeedback } from './PluginFeedback'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import { askToConfirm } from '../../../signals/confirm'
import { MarketplaceChipMenu } from './MarketplaceChipMenu'
import { SetTokenModal } from './SetTokenModal'
import styles from './MarketplaceChip.module.css'
import { errorText, ownErrors } from '../../../lib/own-errors'

interface Props {
  name: string
  autoUpdate: boolean
  isActive: boolean
  onClick: () => void
  onRefresh: () => void
}

export function MarketplaceChip({ name, autoUpdate, isActive, onClick, onRefresh }: Props): JSX.Element {
  const bridge = useBridge()
  const confirm = usePluginFeedback()
  const [updating, setUpdating] = useState(false)
  const [tokenModalOpen, setTokenModalOpen] = useState(false)
  const [localAutoUpdate, setLocalAutoUpdate] = useState(autoUpdate)

  useEffect(() => { setLocalAutoUpdate(autoUpdate) }, [autoUpdate])

  // Listen for background auto-refresh events вЂ” show a subtle spinner on
  // the matching chip so the user sees that refresh actually happened.
  useEffect(() => {
    return bridge.onMarketplaceUpdated((payload) => {
      if (payload.name !== name) return
      setUpdating(false)
      // Р¤РѕРЅРѕРІРѕРµ РѕР±РЅРѕРІР»РµРЅРёРµ РјРѕРіР»Рѕ РѕС‚РєР°Р·Р°С‚СЊ: СЂР°РЅСЊС€Рµ РёСЃС…РѕРґ РґРѕ СЃСЋРґР° РЅРµ РґРѕРµР·Р¶Р°Р» Рё
      // С‡РёРї РіР°СЃРёР» СЃРїРёРЅРЅРµСЂ РјРѕР»С‡Р°, Р±СѓРґС‚Рѕ РѕР±РЅРѕРІР»РµРЅРёРµ РїСЂРѕС€Р»Рѕ (INC-2026-0041).
      // `ok === undefined` вЂ” РѕС‚РїСЂР°РІРёС‚РµР»СЊ СЃС‚Р°СЂРѕРіРѕ РѕР±СЂР°Р·С†Р°, РёСЃС…РѕРґ РЅРµРёР·РІРµСЃС‚РµРЅ:
      // РІС‹РґР°РІР°С‚СЊ РµРіРѕ Р·Р° РѕС‚РєР°Р· РЅРµР»СЊР·СЏ.
      if (payload.ok === false) {
        showToast({
          type: 'error',
          title: name,
          message: payload.error || 'Update failed',
        })
        return
      }
      onRefresh()
    })
  }, [name])

  async function handleUpdate(): Promise<void> {
    setUpdating(true)
    try {
      const result = await ownErrors(bridge).updateMarketplace(name)
      if (result.ok) {
        confirm(`${name} В· ${result.changed ? 'Marketplace updated' : 'Already up to date'}`)
        onRefresh()
      } else {
        showToast({
          type: 'error',
          title: name,
          message: result.error || 'Update failed',
        })
      }
    } catch (err) {
      showToast({
        type: 'error',
        title: name,
        message: errorText(err),
      })
    } finally {
      setUpdating(false)
    }
  }

  async function handleToggleAutoUpdate(next: boolean): Promise<void> {
    // Optimistic вЂ” flip locally, then persist. Revert on failure. Wrapped so
    // an unimplemented channel (null в†’ `null.ok` TypeError) reverts the toggle
    // instead of leaving it lying + throwing an unhandled rejection.
    setLocalAutoUpdate(next)
    try {
      const result = await ownErrors(bridge).setMarketplaceAutoUpdate(name, next)
      if (!result?.ok) {
        setLocalAutoUpdate(!next)
        showToast({ type: 'error', title: name, message: result?.error || 'Plugin management is not available yet' })
      }
    } catch (err) {
      setLocalAutoUpdate(!next)
      showToast({ type: 'error', title: name, message: err instanceof Error ? err.message : String(err) })
    }
  }

  async function handleRemove(): Promise<void> {
    const ok = await askToConfirm({
      title: 'Remove marketplace?',
      text: `Remove the marketplace "${name}" and the plugins installed from it? To use them again, add it again.`,
      confirmLabel: 'Remove',
    })
    if (!ok) return
    try {
      await ownErrors(bridge).removeMarketplace(name)
      onRefresh()
    } catch (err) {
      showToast({ type: 'error', title: name, message: errorText(err) })
    }
  }

  return (
    <>
      <div class={`${styles.chip} ${isActive ? styles.active : ''}`}>
        <Button size="bare" class={styles.name} aria-pressed={isActive} onClick={onClick}>
          {name}
          {updating && <i class="fas fa-sync-alt fa-spin" aria-hidden="true" />}
        </Button>
        <MarketplaceChipMenu
          name={name}
          autoUpdate={localAutoUpdate}
          onUpdate={handleUpdate}
          onToggleAutoUpdate={handleToggleAutoUpdate}
          onSetToken={() => setTokenModalOpen(true)}
          onRemove={handleRemove}
        />
      </div>
      {tokenModalOpen && (
        <SetTokenModal
          marketplaceName={name}
          onClose={() => setTokenModalOpen(false)}
          onDone={() => onRefresh()}
        />
      )}
    </>
  )
}
