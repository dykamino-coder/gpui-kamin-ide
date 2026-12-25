import type { DashboardEngine } from '@kamin/bridge-contracts/dashboard-engines'
import { emptyEngineInventoryMessage } from '../../signals/engines'
import { terminalTitleBanner } from './quick-commands'
import styles from './Terminal.module.css'

/** What an empty console shows. */
export function ConsoleWelcome({ engine }: { engine: DashboardEngine | undefined }) {
  const title = engine?.console.title ?? ''
  const banner = terminalTitleBanner(title)
  return (
    <div class={styles.placeholder}>
      {engine ? (
        <pre
          class={styles.placeholderTitle}
          data-terminal-title={title}
          role="img"
          aria-label={title}
          style={{ fontSize: `min(6px, ${110 / banner.split('\n')[0]!.length}vw)` }}
        >
          {banner}
        </pre>
      ) : (
        <div role="status">{emptyEngineInventoryMessage()}</div>
      )}
      <div class={styles.placeholderHints}>
        <span>Use the quick actions above to get started</span>
      </div>
      <div class={styles.placeholderShortcuts}>
        <div class={styles.shortcutRow}>
          <kbd>Ctrl+C</kbd> Interrupt / Exit
        </div>
        <div class={styles.shortcutRow}>
          <kbd>Ctrl+V</kbd> Paste
        </div>
      </div>
    </div>
  )
}
