import { render } from 'preact'
import '@xterm/xterm/css/xterm.css'
import './theme/icons'
import './theme/global.css'
import './theme/dark-theme.css'
import './theme/light-theme.css'
import './theme/components/chat.css'
import './theme/components/jsonl.css'
import './theme/components/widgets.css'
import './theme/webview-overrides.css'
import './theme/kamin-bridge.css'
import './bridge-shim'
import { applyInitialTheme } from './theme/apply-theme'
import { notifyHostReady } from './lib/host-ready'
import { installExternalLinkHandler } from './lib/external-links'
import { ChatRoot } from './roots/ChatRoot'
import { installCommandApi } from './lib/command-api'
import { connectDrafts, DraftNotice } from './browser/drafts'
import { keepChoicesIn, choiceWarning } from './browser/draft-choices'
import { activeTabId } from './signals/tabs'
import { earlyText } from './lib/early-draft'
import { save as savePlace } from './signals/scroll-memory'
import { settleShownChat } from './lib/unanswered-sends'
import { holdUntilFirstScreen } from './lib/first-screen'

// Nothing is on the screen yet, whatever the page before this one has said.
window.kaminBridge.reportBoundTab?.('')

// Reads the chat's first screen does not need wait until it is drawn
// (lib/first-screen.ts): its own history is asked first.
holdUntilFirstScreen(window.kaminBridge as unknown as Record<string, unknown>, [
  'getConfig', 'getMachineId', 'hooksListPendingPluginApprovals', 'isVscodeAvailable',
  'getEditorSelection', 'listTabSnapshot', 'listSkills',
])

// Drafts live on the host, not in this document: closing the panel keeps them.
// What the host does not have yet outlives the browser of this page as well.
keepChoicesIn(() => localStorage)
connectDrafts()
// Only the native cache asks. The workspace has the draft or leaving()
// has saved the pending choice. Early letters still belong to this page.
Object.assign(window, { __kaminCanSuspend: () => {
  const tab = activeTabId.peek()
  return (!tab || (!earlyText(tab) && !choiceWarning(tab))) && savePlace()
} })
applyInitialTheme()
installExternalLinkHandler()
// `window.bridgeCmd` — scripted access to the same functions the buttons call.
// Installed after `./bridge-shim`, which populates `window.kaminBridge`.
installCommandApi(window.kaminBridge)
// A message an earlier page of the chat sent and never heard of again.
settleShownChat(window.kaminBridge)

const root = document.getElementById('root') ?? (() => {
  const d = document.createElement('div'); d.id = 'root'; document.body.appendChild(d); return d
})()
// Chat = MainPanel (grows) + optional plan/todos aside, laid out in a row.
root.style.cssText = 'display:flex;flex-direction:row;height:100vh;width:100%;overflow:hidden'
// The panel has no shell around the chat: a draft problem is shown above the input.
render(<ChatRoot renderAboveInput={() => <DraftNotice />} />, root)
notifyHostReady()
