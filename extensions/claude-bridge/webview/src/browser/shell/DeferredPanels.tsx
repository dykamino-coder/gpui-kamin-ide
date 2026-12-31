import { Button } from '../../components/ui/Button'
import { useEffect, useLayoutEffect, useState } from 'preact/hooks'
import { LoadingCue } from '../../components/common/LoadingCue'
import { lostLink } from '../../signals/lost-link'
import { activeTabId } from '../../signals/tabs'
import { initializing, initFailure } from '../../signals/ui'
import { hostConsoles } from '../../signals/terminal-cold'
import { LostLinkNotice } from '../../components/chat-header/LostLinkNotice'
import { ConsoleKeys } from '../../components/terminal/ConsoleKeys'

const loadConsole = () => import('../../components/terminal/TerminalPanel')
const loadSettings = () => import('./SettingsPanels')

// Once opened, keep the module (and the live console) across panel changes.
// A chunk failure stays local so the user can still work in the chat.
function usePanel<T extends object>(requested: boolean, load: () => Promise<T>) {
  const [panel, setPanel] = useState<T | null>(null)
  const [failed, setFailed] = useState(false)
  // What could not be loaded without a connection is loaded when it is back.
  const lost = lostLink.value?.to === 'workspace'
  useEffect(() => { if (!lost) setFailed(false) }, [lost])
  useEffect(() => {
    if (!requested || panel || failed) return
    let active = true
    load().then(value => { if (active) setPanel(value) }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [requested, load, panel, failed])
  const pending = failed
    ? <div class="ws-layout-error" role="alert">Panel unavailable. <Button size="compact" onClick={() => setFailed(false)}>Retry</Button></div>
    : <LoadingCue title="Loading…" compact />
  return { panel, pending }
}

export function WorkspaceConsole({ requested }: { requested: boolean }) {
  // Buffer PTY output before the first reveal, including while xterm downloads.
  useLayoutEffect(hostConsoles, [])
  const empty = !activeTabId.value && !initializing.value && !initFailure.value
  const { panel, pending } = usePanel(requested && !empty, loadConsole)
  if (empty) return <div class="ws-console-empty"><i class="fas fa-terminal" aria-hidden="true" />Open a chat to see its console output here.</div>
  return <>
    {panel ? <panel.TerminalPanel visible={requested} showResizeHandle={false} fill /> : requested ? pending : null}
    {activeTabId.value && <ConsoleKeys tabId={activeTabId.value} />}
    <LostLinkNotice place="console" />
  </>
}

export function useSettingsPanels(requested: boolean, sidebar: boolean, close: () => void) {
  const { panel, pending } = usePanel(requested, loadSettings)
  return {
    navigation: panel ? <panel.Navigation close={close} /> : sidebar ? pending : null,
    content: panel ? <panel.Content /> : sidebar ? null : pending,
  }
}
