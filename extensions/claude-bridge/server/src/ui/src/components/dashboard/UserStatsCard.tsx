// The statistics card of one user, with its own All/30d/7d switch. The default
// range comes from the shared batch (signals/users-stats.ts); another range
// fetches just this card.

import { memo, useEffect, useState } from 'preact/compat'
import type { CardData, StatsRange } from '../../signals/users-stats'
import { cards, cardsError, fetchCard, statsBuilding } from '../../signals/users-stats'
import { engineFilter } from './engine'
import { StatsCard } from './StatsCard'

/** A known user without any activity. */
const EMPTY_CARD: CardData = {
  sessions: 0,
  userMessages: 0,
  assistantMessages: 0,
  totalTokens: 0,
  favoriteModel: null,
  models: [],
  activeDays: 0,
  longestStreak: 0,
  peakHour: null,
  days: [],
}

export const UserStatsCard = memo(function UserStatsCard({ subject }: { subject: string }) {
  const engine = engineFilter.value
  const [range, setRange] = useState<StatsRange>('all')
  const [own, setOwn] = useState<{ range: StatsRange; data: CardData | null; error: string | null } | null>(null)
  // Visible before the page batch arrived: fetch just this card (tens of ms)
  // so on-screen cards render as each is ready; the batch fills the rest.
  const [early, setEarly] = useState<CardData | null>(null)
  useEffect(() => {
    setEarly(null)
    if (cards.peek()) return
    let cancelled = false
    fetchCard(subject, 'all')
      // null while statistics are still being built: the card shows progress.
      .then((data) => !cancelled && !cards.peek() && data && setEarly(data))
      .catch(() => {}) // the batch reports errors
    return () => {
      cancelled = true
    }
  }, [subject, engine])
  const shared = cards.value ? (cards.value[subject] ?? EMPTY_CARD) : early
  // Refetch a card's own range once the one-time build finishes.
  const statsReady = statsBuilding.value == null
  useEffect(() => {
    if (range === 'all') {
      setOwn(null)
      return
    }
    let cancelled = false
    setOwn((o) => ({ range, data: o?.data ?? null, error: null }))
    fetchCard(subject, range)
      .then((data) => !cancelled && setOwn({ range, data: data ?? (statsReady ? EMPTY_CARD : null), error: null }))
      .catch((e) => !cancelled && setOwn({ range, data: null, error: String(e) }))
    return () => {
      cancelled = true
    }
  }, [range, subject, engine, statsReady])
  const data = range === 'all' ? shared : (own?.data ?? null)
  const loading =
    range === 'all' ? !shared && !cardsError.value : !own || own.range !== range || (!own.data && !own.error)
  const error = range === 'all' ? cardsError.value : (own?.error ?? null)
  return (
    <StatsCard
      data={data}
      range={range}
      onRange={setRange}
      loading={loading}
      error={error}
      building={statsBuilding.value}
    />
  )
})
