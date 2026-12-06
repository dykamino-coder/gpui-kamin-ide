// createTab contract: the caller gets the new tab's id, or a failure after
// which that tab does not exist. It never completes "later" behind the caller.
//
// The id is minted here, before the request leaves, so the host creates the tab
// under a name the caller already holds. When the invoke fails (deadline, lost
// reply, refused config) the outcome on the host is unknown, so the same port
// sends a close for that id right behind the create: ports deliver in order,
// and the host's close is idempotent, so a create that did run is undone and
// one that did not is a no-op. Nothing can then show up as the active chat
// minutes later and capture a message meant for another conversation.
import type { ConnectionConfig } from '../../shared/types'

type Invoke = (channel: string, ...args: unknown[]) => Promise<unknown>
type Send = (channel: string, ...args: unknown[]) => void

function mintTabId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export async function createTabExplicit(
  inv: Invoke,
  snd: Send,
  config: ConnectionConfig,
  mint: () => string = mintTabId,
): Promise<string> {
  return openWithCallerId(inv, snd, 'tab:create', config, mint, false)
}

/** session:resume under the same contract. The host may answer with the tab
 *  that already holds the conversation: that is success, and nothing is undone. */
export async function resumeTabExplicit(
  inv: Invoke,
  snd: Send,
  config: ConnectionConfig & { conversationId: string },
  mint: () => string = mintTabId,
): Promise<string> {
  return openWithCallerId(inv, snd, 'session:resume', config, mint, true)
}

async function openWithCallerId(
  inv: Invoke,
  snd: Send,
  channel: string,
  config: ConnectionConfig,
  mint: () => string,
  acceptHolder: boolean,
): Promise<string> {
  const tabId = config.tabId || mint()
  try {
    const opened = await inv(channel, { ...config, tabId })
    if (opened === tabId || (acceptHolder && typeof opened === 'string' && opened)) return opened as string
    throw new Error(`${channel} answered ${String(opened)} for ${tabId}`)
  } catch (error) {
    snd('tab:close', tabId)
    throw error
  }
}
