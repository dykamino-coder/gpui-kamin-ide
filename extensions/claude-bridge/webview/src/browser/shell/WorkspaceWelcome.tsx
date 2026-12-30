import { useState } from 'preact/hooks'
import { Mark } from '../../components/common/Mark'
import { Button } from '../../components/ui/Button'
import { newSession } from './session-actions'

export function WorkspaceWelcome() {
  const [opening, setOpening] = useState(false)
  async function start(folder: boolean) {
    if (opening) return
    setOpening(true)
    try { await newSession(folder) } finally { setOpening(false) }
  }
  return <div class="ws-welcome">
    <h1 class="ws-brand"><span aria-hidden="true"><Mark size={40} id="welcome-mark" /></span>KBridge</h1>
    <p>Start a chat in a project or ask a question without a folder.</p>
    <div class="ws-welcome-actions">
      <Button variant="primary" icon="fa-folder-open" disabled={opening} onClick={() => void start(true)}>Choose a folder</Button>
      <Button icon="fa-plus" disabled={opening} onClick={() => void start(false)}>Start without a folder</Button>
    </div>
  </div>
}
