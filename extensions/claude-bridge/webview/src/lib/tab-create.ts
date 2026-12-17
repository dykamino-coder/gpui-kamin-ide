import { mintTabId, openTab } from '@kamin/bridge-browser-client/tab-open'
import type { BridgeTransport } from '@kamin/bridge-browser-client/transport'
import type { ConnectionConfig } from '@kamin/bridge-contracts/types'

export async function createTabExplicit(
  inv: BridgeTransport['inv'],
  snd: BridgeTransport['snd'],
  config: ConnectionConfig,
  mint: () => string = mintTabId,
): Promise<string> {
  return openTab({ inv, snd }, 'tab:create', config, config.tabId || mint())
}

/** session:resume under the same contract. The host may answer with the tab
 *  that already holds the conversation: that is success, and nothing is undone. */
export async function resumeTabExplicit(
  inv: BridgeTransport['inv'],
  snd: BridgeTransport['snd'],
  config: ConnectionConfig & { conversationId: string },
  mint: () => string = mintTabId,
): Promise<string> {
  return openTab({ inv, snd }, 'session:resume', config, config.tabId || mint())
}
