//! Последний полный итог для короткой местной копии спящего чата.
import type { TabInfo } from '@kamin/bridge-contracts/types'
import type { ConversationCostTotals, EngineCost } from '@kamin/bridge-contracts/conversation-cost'

const KEY = 'kbridge.costs.v1'
type Saved = [string, ConversationCostTotals]

export function costKey(tab: TabInfo | undefined): string | undefined {
  if (tab?.account && tab.conversationId && !tab.resumeNotFound)
    return JSON.stringify([tab.account, tab.conversationId])
}

function shares(items: EngineCost[]): boolean {
  return Array.isArray(items) && items.every(p => typeof p?.engine === 'string' &&
    Number.isFinite(p.usd) && Number.isFinite(p.unpricedTokens))
}

function read(): Saved[] {
  try {
    const list: Saved[] = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return list.filter(([, c]) => Number.isFinite(c.cost) && shares(c.engineCosts) && (!c.agents || shares(c.agents)))
  } catch { return [] }
}

export function recentCost(key: string | undefined): ConversationCostTotals | undefined {
  return key ? read().find(([id]) => id === key)?.[1] : undefined
}

export function rememberCost(tab: TabInfo | undefined, total: ConversationCostTotals): void {
  const key = costKey(tab)
  if (!key || total.statistics?.updating) return
  const { cost, engineCosts, modelEstimated, agents } = total
  const snapshot = { cost, engineCosts, modelEstimated, agents }
  const all = read()
  const previous = all.find(([id]) => id === key)?.[1]
  if (previous && JSON.stringify(previous) === JSON.stringify(snapshot)) return
  const list = all.filter(([id]) => id !== key)
  list.push([key, snapshot])
  try { localStorage.setItem(KEY, JSON.stringify(list.slice(-64))) } catch { /* Дождёмся снимка сервера. */ }
}
