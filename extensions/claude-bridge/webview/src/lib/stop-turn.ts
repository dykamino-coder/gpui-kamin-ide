import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { stopAsked } from '../signals/unheard-stop'

/** Every control of the page that stops the running turn of a chat. */
export function stopTurn(bridge: Pick<KaminBridgeApi, 'interruptSession'>, tabId: string): void {
  stopAsked(tabId)
  bridge.interruptSession(tabId)
}
