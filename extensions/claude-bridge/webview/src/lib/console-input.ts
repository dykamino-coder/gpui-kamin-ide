// Keys of the console on their way to the CLI. The host keeps those that do not
// get there in the draft of the chat; without the host this page does the same.
import { NotSentError } from '@kamin/bridge-browser-client/not-sent'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { written } from '@kamin/bridge-contracts/typed-keys'
import { lostLink } from '../signals/lost-link'
import { inputDraftPort } from './input-draft-port'

/** What this page has added to the end of each draft. */
const added = new Map<string, string>()

function keep(tabId: string, keys: string): void {
  if (!written('', keys) && !keys.includes('\x7f')) return
  void inputDraftPort()?.edit(tabId, draft => {
    const own = added.get(tabId) ?? ''
    const goesOn = !!own && draft.text.endsWith(own)
    const before = goesOn ? draft.text.slice(0, -own.length) : draft.text
    const line = written(goesOn ? own.replace(/^\n/, '') : '', keys)
    const mine = line && before && !before.endsWith('\n') ? '\n' + line : line
    if (mine) added.set(tabId, mine)
    else added.delete(tabId)
    return { ...draft, text: before + mine }
  })
}

export function sendKeys(bridge: KaminBridgeApi, tabId: string, keys: string): void {
  if (lostLink.peek()?.to !== 'workspace') {
    try { return bridge.sendInput(tabId, keys) } catch (error) {
      if (!(error instanceof NotSentError)) throw error
    }
  }
  keep(tabId, keys)
}
