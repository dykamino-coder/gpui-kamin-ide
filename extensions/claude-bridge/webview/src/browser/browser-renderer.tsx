import { render } from 'preact'
import '@xterm/xterm/css/xterm.css'
import '../theme/icons'
import '../theme/brand-icons'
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
import { effect } from '@preact/signals'
import { applyInitialTheme, themeChoice } from '../theme/apply-theme'
import { savedTheme, saveTheme } from './page-theme'
import { installHljsThemeSwapper } from '../theme/highlight-theme'
import { notifyHostReady } from '../lib/host-ready'
import { installExternalLinkHandler } from '../lib/external-links'
import { installCommandApi } from '../lib/command-api'
import { connectDrafts } from './drafts'

/** @lintignore Called as `mount` is. */
export { restartSwitchOrder as connectedAgain } from '../signals/tabs'

/** @lintignore Called through the `import('./browser-renderer')` namespace in browser-entry.ts. */
export function mount(root: HTMLElement, signOut: () => void): void {
  connectDrafts()
  themeChoice.value = savedTheme() ?? themeChoice.peek()
  applyInitialTheme()
  effect(() => saveTheme(themeChoice.value))
  installHljsThemeSwapper()
  installExternalLinkHandler()
  installCommandApi(window.kaminBridge)
  root.style.cssText = 'display:flex;height:100%;width:100%;overflow:hidden'
  render(<WorkspaceShell signOut={signOut} />, root)
  notifyHostReady()
}
