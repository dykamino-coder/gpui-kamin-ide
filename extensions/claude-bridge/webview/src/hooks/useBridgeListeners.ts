import { useEffect } from 'preact/hooks'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { reconnectNonce } from '../signals/connection'
import { seedEditorSelection } from '../signals/file-viewer'
import { createActivity, listenToActivity } from './bridge-listeners/activity'
import { listenToHost } from './bridge-listeners/host'
import { listenToMissedRows } from './bridge-listeners/missed-rows'
import type { ListenerPage } from './bridge-listeners/page'
import { listenToQuestions } from './bridge-listeners/questions'
import { listenToSession } from './bridge-listeners/session'
import { listenToStreaming } from './bridge-listeners/streaming'
import { listenToSubmissions } from './bridge-listeners/submissions'
import { listenToTabs } from './bridge-listeners/tabs'
import { listenToTerminal } from './bridge-listeners/terminal'
import { createReplays, listenToTranscript, replayAfterReconnect } from './bridge-listeners/transcript'
import { listenToWorkspace } from './bridge-listeners/workspace'

export type { ToolsSection, WebviewRole } from './bridge-listeners/page'

export function useBridgeListeners(
  bridge: KaminBridgeApi,
  promptDebounceTimers: ListenerPage['promptDebounceTimers'],
  vscodeAvailable: { value: boolean },
  panel: ListenerPage['panel'] = 'chat',
): void {
  useEffect(() => {
    const page: ListenerPage = {
      bridge,
      promptDebounceTimers,
      panel,
      role: panel === 'chat' || panel === 'customize' ? panel : 'tools',
      agentData: panel === 'chat' || panel === 'agents',
      lists: panel === 'chat' || panel === 'todos' || panel === 'plan',
      history: panel !== 'customize' && panel !== 'console',
    }
    bridge.isVscodeAvailable().then(available => {
      vscodeAvailable.value = available
    }, () => { /* The transport has shown the failure; the page has no host editor until it is read again. */ })
    // Seed the composer's "attach file" context with the host editor's CURRENT
    // selection (live updates arrive via onEditorSelection; this covers the
    // window before the first change fires + after a reconnect-reload).
    void seedEditorSelection(() => bridge.getEditorSelection())

    const activity = createActivity(page)
    const replays = createReplays()
    // The tab list comes first: later listeners of the same event expect it applied.
    const tabs = listenToTabs(page, activity, replays)
    const stops = [
      tabs.dispose,
      listenToTerminal(page, activity),
      listenToSession(page, activity),
      listenToTranscript(page, replays),
      listenToMissedRows(page),
      listenToStreaming(page),
      listenToQuestions(page),
      listenToSubmissions(page),
      listenToActivity(page, activity, tabs.hasSnapshot),
      listenToHost(page),
      listenToWorkspace(page),
      replays.dispose,
    ]
    replayAfterReconnect(page)
    // Subscribing cannot replay a list change already missed (before this page listened, while it reloaded or was
    // hidden, or across a reconnect). Pull the host's numbered list now, every time; its revision keeps it in order.
    tabs.pull()

    return () => { for (const stop of stops) stop() }
    // Re-run (tear down + re-subscribe) on a mid-session reconnect so stale subs can't wedge the chat.
  }, [reconnectNonce.value])
}
