// A card's calendar: one square per day, darker with more messages.

import { memo } from 'preact/compat'
import type { CardData, StatsRange } from '../../signals/users-stats'
import { compactNumber, shortModel } from '@kamin/bridge-contracts/number-format'

const WEEKS: Record<StatsRange, number> = { all: 26, '30d': 8, '7d': 5 }
const CELL = 12
const GAP = 3

interface HeatmapCell {
  date: string
  userMessages: number
  assistantMessages: number
  tokens: number
  sessions: number
  models: Record<string, number>
}

function localKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function buildWeekGrid(days: CardData['days'], weeks: number) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const todayDow = (today.getDay() + 6) % 7
  const total = weeks * 7
  const map = new Map(days.map((d) => [d[0], d]))
  const cells: Array<HeatmapCell | null> = []
  const start = new Date(today)
  start.setDate(start.getDate() - (total - 1 - (6 - todayDow)))
  for (let i = 0; i < total; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    if (d > today) {
      cells.push(null)
      continue
    }
    const key = localKey(d)
    const r = map.get(key)
    cells.push(
      r
        ? { date: key, userMessages: r[1], assistantMessages: r[2], tokens: r[3], sessions: r[4], models: r[5] }
        : { date: key, userMessages: 0, assistantMessages: 0, tokens: 0, sessions: 0, models: {} },
    )
  }
  return cells
}

function intensityClass(count: number, max: number): number {
  if (count <= 0) return 0
  const pct = count / Math.max(1, max)
  if (pct < 0.25) return 1
  if (pct < 0.5) return 2
  if (pct < 0.75) return 3
  return 4
}

export const ActivityHeatmap = memo(function ActivityHeatmap({
  days,
  range,
}: {
  days: CardData['days']
  range: StatsRange
}) {
  const cells = buildWeekGrid(days, WEEKS[range])
  const max = Math.max(0, ...cells.map((c) => c?.userMessages ?? 0))
  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: `repeat(${WEEKS[range]},${CELL}px)`,
        gridAutoFlow: 'column',
        gridTemplateRows: `repeat(7,${CELL}px)`,
        gap: GAP,
      }}
    >
      {cells.map((cell, i) => {
        if (!cell) return <div key={i} style={{ width: CELL, height: CELL }} />
        const lvl = intensityClass(cell.userMessages, max)
        const bg =
          lvl === 0
            ? 'var(--bg-tertiary)'
            : `color-mix(in srgb, var(--accent-blue) ${[0, 22, 45, 70, 100][lvl]}%, var(--bg-tertiary))`
        const modelsLine = Object.entries(cell.models)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([m, t]) => `${shortModel(m)}: ${compactNumber(t)}`)
          .join('\n  ')
        const tooltip = [
          cell.date,
          `Sessions: ${cell.sessions}`,
          `User msg: ${cell.userMessages}`,
          `Assistant msg: ${cell.assistantMessages}`,
          `Tokens: ${compactNumber(cell.tokens)}`,
          modelsLine ? `Models:\n  ${modelsLine}` : null,
        ]
          .filter(Boolean)
          .join('\n')
        return (
          <div
            key={i}
            title={tooltip}
            style={{ width: CELL, height: CELL, background: bg, borderRadius: 2, cursor: 'pointer' }}
          />
        )
      })}
    </div>
  )
})
