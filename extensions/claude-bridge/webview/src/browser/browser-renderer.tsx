import { render } from 'preact'
import '@xterm/xterm/css/xterm.css'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '../theme/global.css'
import '../theme/dark-theme.css'
import '../theme/light-theme.css'
import '../theme/components/chat.css'
import '../theme/components/jsonl.css'
import '../theme/components/widgets.css'
import '../theme/webview-overrides.css'
import '../theme/kamin-bridge.css'
import '../bridge-shim'
import { WorkspaceShell } from './WorkspaceShell'
import { applyInitialTheme } from '../theme/apply-theme'
import { installHljsThemeSwapper } from '../theme/highlight-theme'
import { notifyHostReady } from '../lib/host-ready'
import { installExternalLinkHandler } from '../lib/external-links'
import { installCommandApi } from '../lib/command-api'
import { updateShell } from './shell/state'
import { activeTabId } from '../signals/tabs'
import { connectDrafts } from './drafts'

/** @lintignore Called through the `import('./browser-renderer')` namespace in browser-entry.ts. */
export function mount(root: HTMLElement): void {
  window.kaminBridge.openPermissionConsole = tabId => {
    if (tabId === activeTabId.value) updateShell({ type: 'activate', panel: 'console' })
  }
  connectDrafts()
  applyInitialTheme()
  installHljsThemeSwapper()
  installExternalLinkHandler()
  installCommandApi(window.kaminBridge)
  root.style.cssText = 'display:flex;height:100%;width:100%;overflow:hidden'
  render(<WorkspaceShell />, root)
  notifyHostReady()
}
