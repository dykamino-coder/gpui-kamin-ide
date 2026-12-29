// Action row for an installed-but-broken-marketplace card: "Open as
// Marketplace" + double-click-confirm Uninstall.

import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import styles from './PluginCard.module.css'

interface Props {
  marketplace: string
  uninstalling: boolean
  confirmUninstall: boolean
  onUninstall: () => void
  onOpenAsMarketplace?: (marketplaceName: string) => void
}

export function PluginCardBrokenActions({
  marketplace, uninstalling, confirmUninstall, onUninstall, onOpenAsMarketplace,
}: Props): JSX.Element {
  return (
    <div class={styles.brokenActions}>
      {onOpenAsMarketplace && marketplace && (
        <Button
          class={styles.grow}
          onClick={() => onOpenAsMarketplace(marketplace)}
          title={`Browse "${marketplace}" marketplace`}
        >
          <i class="fas fa-store" /> Open as Marketplace
        </Button>
      )}
      <Button variant="danger"
        class={styles.grow}
        onClick={onUninstall}
        disabled={uninstalling}
        title="Uninstall this broken entry"
      >
        {uninstalling
          ? <><i class="fas fa-spinner fa-spin" /> Removing…</>
          : confirmUninstall
            ? <><i class="fas fa-exclamation-triangle" /> Click again</>
            : <><i class="fas fa-trash" /> Uninstall</>}
      </Button>
    </div>
  )
}
