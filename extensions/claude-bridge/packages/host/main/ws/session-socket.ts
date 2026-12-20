// KaminIDE's session socket: the library's Node transport over the `ws`
// package, and the one MCP question relay every tab's socket carries.
import WebSocket from 'ws'
import { ElicitationRelays, type RelayAnswer, type RelayQuestion } from '@kamin/bridge-client/host'
import { nodeSocketFactory, relayQuestions as watchRelay } from '@kamin/bridge-client/node'

export type { RelayAnswer, RelayQuestion }

const relays = new ElicitationRelays()

export const sessionSocket = nodeSocketFactory(WebSocket)

/** Watches a tab's new session socket for the relay's frames. */
export function relayQuestions(socket: WebSocket, tabId: string): void {
  watchRelay(relays, WebSocket, socket, tabId)
}

/** Sends the question to the tab's server, or undefined when it cannot take it. */
export function relayToTab(tabId: string, question: RelayQuestion, signal: AbortSignal): Promise<RelayAnswer> | undefined {
  return relays.relay(tabId, question, signal)
}