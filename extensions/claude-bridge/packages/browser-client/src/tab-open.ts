import type { BridgeTransport } from './transport'

export function mintTabId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c?.randomUUID) return c.randomUUID()
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

// The host creates under a caller-owned id. A lost reply leaves the result
// unknown, so enqueue an idempotent close on the original port, in order.
// Resume can return the existing holder of a conversation instead.
export async function openTab(
  { inv, snd }: Pick<BridgeTransport, 'inv' | 'snd'>,
  channel: 'tab:create' | 'session:resume',
  config: object,
  tabId: string,
  invalidReply?: string,
): Promise<string> {
  try {
    const opened = await inv(channel, { ...config, tabId })
    if (typeof opened === 'string' && opened && (opened === tabId || channel === 'session:resume')) return opened
    throw new Error(invalidReply ?? `${channel} answered ${String(opened)} for ${tabId}`)
  } catch (error) {
    try {
      snd('tab:close', tabId)
    } catch {
      // A disconnected port can also reject the close. Preserve the original failure.
    }
    throw error
  }
}

/** Ordered host decisions for one workspace or native view. Lists have their
 * own revision and never change this cursor. Legacy switches lack a sequence. */
export class TabSwitchOrder {
  generation = 0
  private seq = -1

  take(seq: unknown, generation: unknown = 0): boolean {
    if (typeof generation !== 'number' || generation < this.generation) return false
    if (generation > this.generation) {
      this.generation = generation
      this.seq = -1
    }
    if (typeof seq !== 'number') return true
    if (seq <= this.seq) return false
    this.seq = seq
    return true
  }
}
