import { signal } from '@preact/signals'
import { useState } from 'preact/hooks'
import { NetworkCheckModal } from '../dashboard/NetworkCheckModal'
import { ask, tell } from '../../signals/ask'
import { theme, toggleTheme } from '../../signals/ui'
import { api } from '../../services/api-client'
import { messageOf } from '../../utils/formatters'
import styles from './Header.module.css'
import { callJson } from '../../services/http'

const installerAvailable = signal(false)

// Check whether the KaminIDE installer is present on the server (findInstaller
// prefers the KaminIDE setup.exe) so we only show the download button when it
// can actually be fetched.
callJson('download.check')
  .then((d) => {
    installerAvailable.value = (d as { available?: boolean }).available === true
  })
  .catch(() => {})

const ASCII_BANNER = `\
 ██████╗ ██████╗ ███████╗███╗   ██╗     ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗    ███╗   ███╗ █████╗ ██╗  ██╗    ██████╗ ██████╗ ██╗██████╗  ██████╗ ███████╗
██╔═══██╗██╔══██╗██╔════╝████╗  ██║    ██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝    ████╗ ████║██╔══██╗╚██╗██╔╝    ██╔══██╗██╔══██╗██║██╔══██╗██╔════╝ ██╔════╝
██║   ██║██████╔╝█████╗  ██╔██╗ ██║    ██║     ██║     ███████║██║   ██║██║  ██║█████╗      ██╔████╔██║███████║ ╚███╔╝     ██████╔╝██████╔╝██║██║  ██║██║  ███╗█████╗
██║   ██║██╔═══╝ ██╔══╝  ██║╚██╗██║    ██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝      ██║╚██╔╝██║██╔══██║ ██╔██╗     ██╔══██╗██╔══██╗██║██║  ██║██║   ██║██╔══╝
╚██████╔╝██║     ███████╗██║ ╚████║    ╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗    ██║ ╚═╝ ██║██║  ██║██╔╝ ██╗    ██████╔╝██║  ██║██║██████╔╝╚██████╔╝███████╗
 ╚═════╝ ╚═╝     ╚══════╝╚═╝  ╚═══╝     ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝    ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝    ╚═════╝ ╚═╝  ╚═╝╚═╝╚═════╝  ╚═════╝ ╚══════╝`

async function handleClearHistory() {
  const agreed = await ask({
    title: 'Clear history?',
    text: 'The whole request history will be deleted. This cannot be undone.',
    action: 'Clear history',
  })
  if (agreed) await api.clearHistory().catch((error) => tell('The history was not cleared', messageOf(error)))
}

export function Header() {
  const [networkOpen, setNetworkOpen] = useState(false)
  return (
    <header class={styles.header}>
      <div class={styles.left}>
        <pre class={styles.ascii}>{ASCII_BANNER}</pre>
      </div>
      <div class={styles.right}>
        <button
          class={styles.downloadBtn}
          onClick={() => setNetworkOpen(true)}
          aria-label="Network check"
          title="Check engine network access"
        >
          <i class="fa-solid fa-network-wired" />
          <span>Network check</span>
        </button>
        {installerAvailable.value && (
          <a
            href="/download"
            target="_blank"
            rel="noopener"
            class={styles.downloadBtn}
            title="Download KaminIDE (Windows)"
          >
            <i class="fa-solid fa-download" />
            <span>KaminIDE</span>
          </a>
        )}
        <button class={styles.actionBtn} onClick={handleClearHistory} title="Clear all request history">
          <i class="fa-solid fa-trash" />
        </button>
        <button
          class={styles.actionBtn}
          onClick={toggleTheme}
          title={theme.value === 'dark' ? 'Light theme' : 'Dark theme'}
        >
          <i class={`fa-solid ${theme.value === 'dark' ? 'fa-moon' : 'fa-sun'}`} />
        </button>
      </div>
      {networkOpen && <NetworkCheckModal onClose={() => setNetworkOpen(false)} />}
    </header>
  )
}
