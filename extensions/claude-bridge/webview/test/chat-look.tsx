// The chat page with synthetic rows, for looking at its style without a host:
// `npx vite --port 5179`, then /test/chat-look.html?theme=light&state=work|new|ask|permit|confirm|gate|agents|todos|usage|browser
import { render } from 'preact'
import { KNOWN_ENGINES, type TabInfo } from '@kamin/bridge-contracts/types'
import '../src/theme/icons'
import '../src/theme/global.css'
import '../src/theme/dark-theme.css'
import '../src/theme/light-theme.css'
import '../src/theme/components/chat.css'
import '../src/theme/components/jsonl.css'
import '../src/theme/components/widgets.css'
import '../src/theme/webview-overrides.css'
import '../src/theme/kamin-bridge.css'
import { applyInitialTheme } from '../src/theme/apply-theme'
import { ChatRoot } from '../src/roots/ChatRoot'
import { WorkspaceShell } from '../src/browser/WorkspaceShell'
import { connectDrafts } from '../src/browser/drafts'
import { shellState } from '../src/browser/shell/state'
import { defaultShellState } from '@kamin/bridge-contracts/workspace-shell'
import { AgentsToolPanel } from '../src/components/agent-tiles/AgentsToolPanel'
import { ToolsUsagePanel } from '../src/components/tool-usage/ToolsUsagePanel'
import { TodoList } from '../src/components/right-panel/TodoList'
import { tabAgentTrees } from '../src/signals/agents'
import { newAgentTree } from '../src/signals/agent-lifecycle'
import { recordToolUsage } from '../src/signals/tool-usage'
import { appendJsonlEntries } from '../src/signals/jsonl'
import { activeTabId, tabs } from '../src/signals/tabs'
import { engines, receiveEngineModels, serverListsEngines } from '../src/signals/agent'
import { jsonlEntriesByTab } from '../src/signals/jsonl-store'
import { hasToken, initializing } from '../src/signals/ui'
import { usageByTab } from '../src/signals/session-usage'
import { tabPromptReady } from '../src/signals/connection'
import { showQuestion } from '../src/signals/widgets'
import { askToConfirm } from '../src/signals/confirm'
import type { JsonlEntryData } from '../src/types/jsonl'

const query = new URLSearchParams(location.search)
const state = query.get('state') ?? 'idle'
document.documentElement.classList.add(query.get('theme') === 'light' ? 'vscode-light' : 'vscode-dark')

const answers: Record<string, unknown> = {
  getConfig: {}, getSavedSessions: [], listSkills: [], listTabSnapshot: [], getEditorSelection: null, isVscodeAvailable: false,
}
window.kaminBridge = new Proxy({}, {
  get: (_, name) => name === 'ownErrors' ? window.kaminBridge
    : String(name).startsWith('on') ? () => () => {}
    : name === 'getVersion' ? () => '' : async () => String(name) in answers ? answers[String(name)] : [],
}) as typeof window.kaminBridge

const id = 'look'
const at = (seconds: number) => new Date(Date.now() - 600_000 + seconds * 1000).toISOString()
let row = 0
const uuid = () => `row-${++row}`
const says = (text: string, seconds: number) => ({ type: 'user', uuid: uuid(), timestamp: at(seconds), message: { role: 'user', content: text } })
const replies = (seconds: number, ...content: unknown[]) => ({ type: 'assistant', uuid: uuid(), timestamp: at(seconds), engine: 'claude',
  message: { id: uuid(), role: 'assistant', model: 'claude-opus-5-6', content, stop_reason: 'end_turn' } })
const call = (name: string, input: unknown) => ({ type: 'tool_use', id: uuid(), name, input })
const result = (of: { id: string }, content: string, seconds: number, isError = false) => ({ type: 'user', uuid: uuid(), timestamp: at(seconds),
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: of.id, content, is_error: isError }] } })
const text = (value: string) => ({ type: 'text', text: value })

const read = call('Read', { file_path: 'src/state/overlays_main.rs' })
const grep = call('Grep', { pattern: 'shadow_bounds' })
const run = call('Bash', { command: 'cargo test -p kaminide-gpui overlay' })
const edit = call('Edit', { file_path: 'crates/shell/src/ui/overlay_cover.rs',
  old_string: 'let area = self.at;\nwindow.cover(area);', new_string: 'let area = self.at.dilate(blur * 3.0);\nwindow.cover(area);\nwindow.request_shadow(area);' })
const entries = [
  says('The menu loses its shadow while it opens. Find out why and fix it.', 0),
  replies(4, { type: 'thinking', thinking: 'The covered area is computed from the box.' }, text('I will look at how the area of a menu is computed.')),
  replies(9, read), result(read, 'fn cover(&self) {}', 10), replies(12, grep), result(grep, '3 matches', 13),
  replies(20, run), result(run, 'test result: FAILED. 1 failed', 40, true),
  replies(60, text(`The area was taken from the box alone, **without the blurred edge** of its shadow. I widened it by three blur radii in \`overlay_cover.rs\`:

\`\`\`rust
// What the shadow writes: its rectangle with the gaussian tail.
let area = self.at.dilate(blur * 3.0);
window.cover(area);
\`\`\`

What changed:

- the shadow is whole from the first frame;
- a closed menu leaves no trace;
- 12 tests passed, see [the run](https://example.com).

| Case | Before | After |
|---|---|---|
| Menu | cut | whole |
| Dialog | cut | whole |`)),
  replies(64, edit), result(edit, 'ok', 65),
  says('And in the light theme?', 90),
  ...(state === 'idle' ? [replies(96, text('The same code draws both themes, so the light one is fixed as well.'))] : []),
] as unknown as JsonlEntryData[]

/** What a host would have told the page; its start code clears it once. */
function fill(): void {
  engines.value = KNOWN_ENGINES
  serverListsEngines.value = true
  hasToken.value = state !== 'gate'
  tabs.value = [{ id, engine: 'claude', model: 'claude-opus-5-6', label: 'Menu shadow', sessionTitle: 'Menu shadow', cwd: 'C:/work/app',
    folderName: 'app', status: 'connected', createdAt: at(0), sessionId: id, conversationId: id } as TabInfo]
  for (const info of KNOWN_ENGINES) receiveEngineModels({ engine: info.id, models: [{ id: info.id === 'claude' ? 'claude-opus-5-6' : `${info.id}-model`,
    model: info.id === 'claude' ? 'claude-opus-5-6' : `${info.id}-model`, displayName: info.id === 'claude' ? 'Claude Opus 5.6' : `${info.name} model`,
    description: 'For hard work', isDefault: true, defaultReasoningEffort: null, reasoningEfforts: [] }] })
  if (state !== 'new') jsonlEntriesByTab.value = new Map([[id, entries]])
  tabPromptReady.value = new Map([[id, true]])
  const hour = 3_600_000
  const window5 = (key: string, label: string, percent: number, hours: number) => ({ id: key, label, percent, resetsAt: new Date(Date.now() + hours * hour).toISOString() })
  usageByTab.value = new Map([[id, { windows: [window5('five_hour', '5h', 34, 2), window5('seven_day', '7d', 71, 60)], contextPercent: 21,
    contextTokens: 212_000, contextWindowSize: 1_000_000, model: 'claude-opus-5-6', effort: 'high', observedAt: at(96), engine: 'claude' } as never]])
  activeTabId.value = id
  initializing.value = false
  if (state === 'ask') showQuestion(id, 'askUser', 'q1', { tabId: id, data: { requestId: 'q1', question: 'Which themes should the fix cover?',
    options: ['Both themes', 'Only the dark one', 'Ask me again after the release'] } } as never)
  if (state === 'permit') showQuestion(id, 'permission', 'p1', { tabId: id, request: { requestId: 'p1', toolName: 'Bash', input: { command: 'cargo test -p kaminide-gpui' },
    message: 'Claude wants to run a command' } } as never)
}

applyInitialTheme()
const root = document.getElementById('root')!
root.style.cssText = 'display:flex;flex-direction:row;height:100vh;width:100%;overflow:hidden'
fill()
const TOOLS = { agents: AgentsToolPanel, todos: TodoList, usage: ToolsUsagePanel }
const Tool = TOOLS[state as keyof typeof TOOLS]
if (Tool) {
  recordToolUsage(id, entries as never)
  appendJsonlEntries(id, [replies(200, call('TodoWrite', { todos: [
    { content: 'Find where the known end is lost', status: 'completed' }, { content: 'Keep the cached status on a bare search', status: 'completed' },
    { content: 'Run the client suite', activeForm: 'Running the client suite', status: 'in_progress' }, { content: 'Write the incident card', status: 'pending' },
  ] }))] as never)
  const agent = (name: string, status: string, more = {}) => [name, { id: name, name, status, agentType: 'general-purpose', model: 'claude-opus-5-6', startedAt: Date.now(), ...more }] as const
  const tree = newAgentTree()
  tabAgentTrees.value = new Map([[id, { ...tree, standaloneAgents: new Map([agent('Client tests', 'running'), agent('Card for the incident', 'running'), agent('Review of the shadow fix', 'done')]) } as never]])
  render(<div style="display:flex;flex-direction:column;height:100%;width:100%;overflow:auto;padding:8px;gap:10px;box-sizing:border-box"><Tool /></div>, root)
} else if (state === 'browser') {
  shellState.value = { ...defaultShellState(), expandedProjects: ['C:/work/app'] }
  connectDrafts()
  render(<WorkspaceShell signOut={() => {}} />, root)
  setTimeout(fill, 500)
} else {
  render(<ChatRoot />, root)
  setTimeout(fill, 500)
}
if (state === 'confirm') setTimeout(() => void askToConfirm({ title: 'Delete session?', text: 'Its history on the server goes too. Project files stay.', confirmLabel: 'Delete session' }), 900)
