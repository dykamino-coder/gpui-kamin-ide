// What the agents of a chat spent. An agent writes a transcript of its own,
// which the chat's journal and the cost folded from it never hold. The
// statistics read those transcripts and count them to the chat's owner
// (stats/database/usage-owner.ts); the chat shows the same sums, so that its
// figure and its share of the owner's spend agree.
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ConversationCostTotals, EngineCost } from '@kamin/bridge-contracts/conversation-cost'
import { LEGACY_ENGINE } from '@kamin/bridge-contracts/types'
import { conversationSubagentsDirs } from '../conversation/segment-subagents'
import { addTableRow, SpendBook } from '../dashboard/controllers/engine-spend'
import { warnLog } from '../logging'
import type { KeyedSpendRow } from '../stats/database/engine-costs'
import type { PtySession } from '../types/pty'
import { registeredTimers } from '../utils/registered-timers'

const { setTimeout } = registeredTimers('core.pty.agents-cost')
/** Several changes of the statistics are read together. */
const READ_DELAY_MS = 500
/** How often a working chat's agent transcripts go to the statistics. */
const SWEEP_EVERY_MS = 30_000
/** The periodic sweep covers what was written longer ago. */
const SWEPT_BEFORE_MS = 5 * 60_000

type Show = (agents: EngineCost[]) => void
const shown = new WeakMap<PtySession, Show>()
const swept = new WeakMap<PtySession, number>()
const waiting = new WeakSet<PtySession>()
let reading: ReturnType<typeof setTimeout> | undefined

/** `<project>/<chat>/subagents` of each engine the chat ran on. */
function agentFolders(session: PtySession): string[] {
  if (session.conversation) return conversationSubagentsDirs(session.conversation)
  const file = session.jsonlWatcher?.getFilePath()
  return file ? [path.join(file.replace(/\.jsonl$/, ''), 'subagents')] : []
}
const chatOf = (folder: string): string => path.basename(path.dirname(folder))

export function agentsCost(rows: readonly KeyedSpendRow[], chats: readonly string[]): EngineCost[] {
  const book = new SpendBook()
  for (const row of rows) if (chats.includes(row.key)) addTableRow(book.at('', row.engine), row)
  return Object.entries(book.summaries(''))
    .filter(([, spend]) => spend.usd > 0 || spend.unpricedTokens > 0)
    .map(([engine, { usd, unpricedTokens, estimatedModelTokens }]) => ({
      engine,
      usd,
      unpricedTokens,
      ...(usd > 0 ? { tablePriced: true } : {}),
      ...(estimatedModelTokens ? { modelEstimated: true } : {}),
    }))
}

/** The chat's totals with its agents' part in them, and named. */
export function withAgents(own: ConversationCostTotals, agents: EngineCost[]): ConversationCostTotals {
  if (!agents.length) return own
  const totals = { ...own, engineCosts: own.engineCosts.map((cost) => ({ ...cost })), agents }
  for (const part of agents) {
    const claude = part.engine === LEGACY_ENGINE
    if (claude) {
      totals.cost += part.usd
      if (part.modelEstimated) totals.modelEstimated = true
      if (!part.unpricedTokens) continue
    }
    const share = claude ? { ...part, usd: 0 } : part
    const same = totals.engineCosts.find(({ engine }) => engine === part.engine)
    if (!same) totals.engineCosts.push({ ...share })
    else {
      same.usd += share.usd
      same.unpricedTokens += share.unpricedTokens
      if (share.tablePriced) same.tablePriced = true
      if (share.modelEstimated) same.modelEstimated = true
    }
  }
  return totals
}

/** Разовая доля помощников у спящего чата. Каталоги взяты из уже
 *  разрешённого журнала или его манифеста, как у запущенного чата. */
export async function previewAgentsCost(transcript: string, dir?: string): Promise<EngineCost[]> {
  try {
    const ids = dir ? conversationSubagentsDirs({ dir }).map(chatOf) : [path.basename(transcript, '.jsonl')]
    if (!ids.length) return []
    const { rollupReady } = await import('../stats/database/rollup-source')
    if (!rollupReady()) return []
    const { getDb } = await import('../stats/database/lifecycle')
    const { agentSpendRows } = await import('../stats/database/engine-costs')
    return agentsCost(await agentSpendRows(await getDb(), ids), ids)
  } catch (error) {
    warnLog('Cannot read agent usage', { error: String(error) })
    return []
  }
}

/** Shows the agents' part whenever the statistics of the chat's agents change. */
export function showAgentsCost(session: PtySession, show: Show): void {
  shown.set(session, show)
}

/** The chat spent something: its agents may have too. */
export function agentsCostChanged(session: PtySession): void {
  readAgentsCost()
  if (waiting.has(session)) return
  waiting.add(session)
  const last = swept.get(session) ?? 0
  setTimeout(
    () => {
      waiting.delete(session)
      void sweepAgents(session).catch((error) => warnLog('Cannot count agent usage', { error: String(error) }))
    },
    Math.max(0, last + SWEEP_EVERY_MS - Date.now()),
  ).unref?.()
}

async function sweepAgents(session: PtySession): Promise<void> {
  const since = swept.get(session) ?? Date.now() - SWEPT_BEFORE_MS
  swept.set(session, Date.now())
  for (const folder of agentFolders(session)) {
    for (const name of await fsp.readdir(folder).catch(() => [])) {
      if (!name.endsWith('.jsonl')) continue
      const file = path.join(folder, name)
      const stat = await fsp.stat(file).catch(() => null)
      if (!stat || stat.mtimeMs < since) continue
      const { sweepOneByPath } = await import('../stats/jsonl-sweeper')
      while ((await sweepOneByPath(file, true, chatOf(folder))).pending);
    }
  }
}

/** Reads the agents' part of every open chat, once for a burst of changes. */
export function readAgentsCost(): void {
  reading ??= setTimeout(() => {
    reading = undefined
    void read().catch((error) => warnLog('Cannot read agent usage', { error: String(error) }))
  }, READ_DELAY_MS)
  reading.unref?.()
}

async function read(): Promise<void> {
  const { getAllSessions } = await import('./session-core')
  const open = getAllSessions().flatMap((session) => {
    const show = shown.get(session)
    const chats = show ? agentFolders(session).map(chatOf) : []
    return show && chats.length ? [{ session, show, chats }] : []
  })
  if (!open.length) return
  const { rollupReady } = await import('../stats/database/rollup-source')
  if (!rollupReady()) return // its build ends with a change
  const { getDb } = await import('../stats/database/lifecycle')
  const { agentSpendRows } = await import('../stats/database/engine-costs')
  const rows = await agentSpendRows(await getDb(), [...new Set(open.flatMap(({ chats }) => chats))])
  for (const { session, show, chats } of open)
    // A /clear while the statistics were read has started another chat.
    if (agentFolders(session).map(chatOf).join() === chats.join()) show(agentsCost(rows, chats))
}
