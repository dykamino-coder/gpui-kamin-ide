// The grid of statistics cards: everyone first, then one per user. A card
// mounts when it comes near the viewport, so a long grid costs what is seen.

import { useEffect, useMemo, useRef, useState } from 'preact/compat'
import { cards, cardsError, refreshCards, subscribeUserStats, users } from '../../signals/users-stats'
import { Card } from '../shared'
import { LoadFailed } from '../shared/LoadFailed'
import { engineFilter, EngineFilterTabs } from './engine'
import { UserStatsCard } from './UserStatsCard'

/** Mounts its card when it comes within one screen of the viewport, then keeps it. */
function LazyCard({ subject }: { subject: string }) {
  const engine = engineFilter.value
  const ref = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || seen) return
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true)
          io.disconnect()
        }
      },
      { rootMargin: '100% 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [seen])
  return (
    <div ref={ref} style={{ minWidth: 0, contentVisibility: 'auto', containIntrinsicSize: 'auto 420px' }}>
      {seen ? <UserStatsCard key={`${subject}|${engine}`} subject={subject} /> : <div style={{ height: 420 }} />}
    </div>
  )
}

const headerStyle = {
  fontSize: 12,
  color: 'var(--text-secondary)',
  fontWeight: 700,
  marginBottom: 4,
  textTransform: 'uppercase' as const,
  letterSpacing: '0.04em',
}

export function TokensStatsGrid() {
  useEffect(() => subscribeUserStats({ cards: true }), [])
  const list = users.value
  // Card order is fixed on first load (new users appended) so the grid
  // never reshuffles while someone reads it.
  const order = useRef<string[]>([])
  const names = useMemo(() => {
    const present = new Set(list.filter((u) => u.userName && u.userName.trim()).map((u) => u.userName))
    const kept = order.current.filter((n) => present.has(n))
    for (const n of present) if (!kept.includes(n)) kept.push(n)
    order.current = kept
    return kept
  }, [list])
  if (cardsError.value && !cards.value && list.length === 0)
    return (
      <Card>
        <LoadFailed what="the statistics of users" retry={refreshCards} />
      </Card>
    )
  if (list.length === 0 && !cards.value)
    return (
      <Card>
        <div style={{ padding: 20, color: 'var(--text-muted)' }}>Loading users…</div>
      </Card>
    )
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(420px, 100%), 1fr))', gap: 14 }}>
      <div style={{ minWidth: 0 }}>
        <div style={headerStyle}>
          <span style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span>
              <i class="fa-solid fa-globe" style={{ marginRight: 6, opacity: 0.6 }} />
              All tokens
            </span>
            {/* One engine filter for every card of the grid. */}
            <EngineFilterTabs />
          </span>
        </div>
        <LazyCard subject="*" />
      </div>
      {names.map((name) => (
        <div key={name} style={{ minWidth: 0 }}>
          <div style={headerStyle}>
            <i class="fa-solid fa-id-badge" style={{ marginRight: 6, opacity: 0.6 }} />
            {name}
          </div>
          <LazyCard subject={name} />
        </div>
      ))}
    </div>
  )
}
