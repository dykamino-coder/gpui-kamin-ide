// Authless visual acceptance fixture: real client components, synthetic registry
// and sessions. Never loaded by the desktop or browser production entry points.
import { render } from 'preact'
import { KNOWN_ENGINES, type TabInfo, type SavedSession } from '@kamin/bridge-contracts/types'
import { ModelDropdown } from '../src/components/dropdown/ModelDropdown'
import { SessionTabs } from '../src/browser/shell/SessionTabs'
import { SessionSidebar } from '../src/browser/shell/SessionSidebar'
import { SystemEntry } from '../src/components/jsonl-viewer/SystemEntry'
import { EngineIcon } from '../src/components/common/EngineIcon'
import { activeTabId, tabs } from '../src/signals/tabs'
import { savedSessionsSignal } from '../src/signals/saved-sessions'
import { engines, receiveEngineModels, serverListsEngines } from '../src/signals/agent'
import { shellState } from '../src/browser/shell/state'
import '@fortawesome/fontawesome-free/css/all.min.css'
import '../src/theme/global.css'
import '../src/theme/dark-theme.css'
import '../src/theme/light-theme.css'
import '../src/theme/components/chat.css'
import '../src/theme/components/jsonl.css'
import '../src/theme/components/widgets.css'
import '../src/theme/webview-overrides.css'
import '../src/theme/kamin-bridge.css'
import '../src/browser/shell/browser-theme.css'
import '../src/browser/shell/workspace-shell.css'

const now = new Date().toISOString()
engines.value = KNOWN_ENGINES
serverListsEngines.value = true
tabs.value = KNOWN_ENGINES.map(info => ({ id: info.id, engine: info.id, model: `example-${info.id}`,
  label: info.name, sessionTitle: info.name, cwd: '/project', folderName: 'project',
  status: 'connected', createdAt: now } as TabInfo))
activeTabId.value = tabs.value[0]!.id
savedSessionsSignal.value = KNOWN_ENGINES.map(info => ({ conversationId: `saved-${info.id}`, engine: info.id,
  label: `${info.name} history`, cwd: '/project', lastActivity: now } as SavedSession))
shellState.value = { ...shellState.value, expandedProjects: ['/project'] }
for (const info of KNOWN_ENGINES) receiveEngineModels({ engine: info.id,
  models: [{ id: `example-${info.id}`, model: `example-${info.id}`, displayName: `${info.name} model`,
    description: 'Acceptance fixture model', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }] })
window.kaminBridge = {
  getSavedSessions: async () => savedSessionsSignal.peek(), onSavedSessionsChanged: () => () => {},
  requestEngineModels: () => {}, requestCodexModels: () => {}, saveTabsState: async () => {},
  getConfig: async () => ({}),
} as unknown as typeof window.kaminBridge

function Fixture() {
  return <main class="ws-shell">
    <h1>Chat client · engine brands</h1>
    <section class="menu-stage"><h2>Model selector</h2><ModelDropdown /></section>
    <h2>Conversation tabs</h2><div class="ws-topbar"><SessionTabs /></div>
    <div class="examples"><section><h2>Session list</h2><SessionSidebar /></section>
      <section class="notices"><h2>Engine / model changes</h2>
        {KNOWN_ENGINES.map(info => <SystemEntry entry={{ type: 'system', subtype: 'engine_switch', uuid: info.id,
          engine: info.id, model: `example-${info.id}`, content: `→ example-${info.id}` }} />)}
        <h2>Old server fallback</h2><p>{KNOWN_ENGINES.map(({ brandIcon: _brand, ...info }) => <span class="sample"><EngineIcon info={info} /> {info.name}</span>)}</p>
        <h2>Signed out engine</h2><p class="sample"><EngineIcon engine="codex" muted /> ChatGPT · not signed in</p>
      </section></div>
  </main>
}
const css = document.createElement('style')
// Production hosts fill and clip the viewport; the fixture must expose every
// section to full-page screenshots, including below the fold on narrow screens.
css.textContent = 'html,body,#app{height:auto!important;overflow:visible!important}'
css.textContent += `body{overflow:auto}main.ws-shell{display:block;height:auto;overflow:visible;padding:20px;max-width:1200px;margin:auto}h1{font-size:20px;margin-bottom:20px}h2{font-size:13px;margin:16px 0;color:var(--text-secondary)}.menu-stage{height:500px;display:flex;flex-direction:column;align-items:flex-end;justify-content:flex-end;padding-bottom:20px}.examples{display:flex;gap:24px}.examples>section{min-width:0;flex:1}.ws-sidebar{width:100%;height:330px}.sample{display:inline-flex;align-items:center;gap:6px;margin:8px}.notices .jsonl-entry{margin:10px 0!important}@media(max-width:600px){main{padding:12px}.examples{flex-direction:column;gap:0}.menu-stage{height:570px}.ws-session-tabs{overflow-x:auto}.notices{padding-bottom:20px}}`
document.head.append(css)
render(<Fixture />, document.getElementById('app')!)
