import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { aggregateLocal, DayStats } from '../../../utils/stats-local'
import { compactNumber, hourLabel, shortModel } from '@kamin/bridge-contracts/number-format'
import { formatDate, type OnHover } from './stats-format'
import type { Overview } from './useStatsOverview'

const cellSize = 14
const cellGap = 3

// Fun "you've used X× more than" comparisons. Each entry is a rough
// whole-text token estimate (~1.2× word count for English). Picked at
// random per panel mount so the stat doesn't get stale on re-visits.
// Numbers are public-domain word-count guesses + tokenizer estimate;
// not a precise tokenization run, so the suffix "≈" is implied.
const TOKEN_COMPARISONS: Array<{ name: string; tokens: number }> = [
  { name: 'The Lord of the Rings (trilogy)', tokens: 576_000 },
  { name: 'War and Peace', tokens: 690_000 },
  { name: 'the King James Bible', tokens: 1_050_000 },
  { name: 'all 7 Harry Potter books', tokens: 1_400_000 },
  { name: 'A Song of Ice and Fire (5 books)', tokens: 2_100_000 },
  { name: 'Don Quixote', tokens: 600_000 },
  { name: 'James Joyce\'s Ulysses', tokens: 320_000 },
  { name: 'Moby-Dick', tokens: 250_000 },
  { name: 'Atlas Shrugged', tokens: 730_000 },
  { name: 'Pride and Prejudice', tokens: 160_000 },
]

function pickComparison(): { name: string; tokens: number } {
  return TOKEN_COMPARISONS[Math.floor(Math.random() * TOKEN_COMPARISONS.length)]!
}

function buildWeekGrid(heatmap: DayStats[], weeks: number): {
  cells: Array<DayStats | null>
  cols: number
} {
  const today = new Date(); today.setHours(0, 0, 0, 0)
  const todayDow = (today.getDay() + 6) % 7 // Mon=0…Sun=6
  const totalCells = weeks * 7
  const first = today.getDate() - (totalCells - 1 - (6 - todayDow))
  const map = new Map(heatmap.map(d => [d.date, d]))
  // Use local day key (matches aggregateLocal output).
  const fmtLocal = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const cells: Array<DayStats | null> = []
  for (let i = 0; i < totalCells; i++) {
    // Calendar days, not 24-hour steps: a clock change must not repeat or skip one.
    const d = new Date(today.getFullYear(), today.getMonth(), first + i)
    if (d > today) { cells.push(null); continue }
    const key = fmtLocal(d)
    cells.push(map.get(key) ?? { date: key, userMessages: 0, assistantMessages: 0, tokens: 0, sessions: 0, models: {} })
  }
  return { cells, cols: weeks }
}

function intensityClass(count: number, max: number): number {
  if (count <= 0) return 0
  const pct = count / Math.max(1, max)
  if (pct < 0.25) return 1
  if (pct < 0.5) return 2
  if (pct < 0.75) return 3
  return 4
}

function Metric({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div style="background:var(--bg-base);border:1px solid var(--bg-surface);border-radius:var(--radius-sm);padding:10px 12px">
      <div style="font-size:var(--fs-xs);color:var(--text-muted);margin-bottom:2px">{label}</div>
      <div style="font-size:16px;font-weight:700;color:var(--text-primary)">{value}</div>
    </div>
  )
}

/** Totals and the calendar of messages; `weeks` is how far back it goes. */
export function OverviewView({ data, local, weeks, onHover }: {
  data: Overview
  local: ReturnType<typeof aggregateLocal>
  weeks: number
  onHover: OnHover
}): JSX.Element {
  // One comparison for as long as the view is open.
  const [comparison] = useState(pickComparison)
  const grid = buildWeekGrid(local.heatmap, weeks)
  const max = Math.max(...grid.cells.map(c => c?.userMessages ?? 0))
  const comparisonMul = data.totalTokens > 0 ? data.totalTokens / comparison.tokens : 0
  return (
    <>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:10px">
        <Metric label="Sessions" value={compactNumber(data.sessions)} />
        <Metric label="User msg" value={compactNumber(data.userMessages)} />
        <Metric label="Assistant msg" value={compactNumber(data.assistantMessages)} />
        <Metric label="Session tokens" value={compactNumber(data.totalTokens)} />
      </div>
      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-bottom:14px">
        <Metric label="Active days" value={String(local.activeDays)} />
        <Metric label="Longest streak" value={`${local.longestStreak}d`} />
        <Metric label="Peak hour" value={hourLabel(local.peakHour)} />
        <Metric label="Favorite model" value={shortModel(data.favoriteModel)} />
      </div>

      <div style="position:relative">
        <div style={`display:grid;grid-template-columns:repeat(${grid.cols},${cellSize}px);grid-auto-flow:column;grid-template-rows:repeat(7,${cellSize}px);gap:${cellGap}px`}>
          {grid.cells.map((cell, i) => {
            if (!cell) return <div key={i} style={`width:${cellSize}px;height:${cellSize}px`} />
            const lvl = intensityClass(cell.userMessages, max)
            const bg = lvl === 0
              ? 'var(--bg-surface)'
              : `color-mix(in srgb, var(--accent-action) ${[0, 22, 45, 70, 100][lvl]}%, var(--bg-surface))`
            return (
              <div
                key={i}
                style={`width:${cellSize}px;height:${cellSize}px;background:${bg};border-radius:3px;cursor:pointer`}
                onMouseEnter={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
                  const modelsLine = Object.entries(cell.models)
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 3)
                    .map(([m, t]) => `${shortModel(m)}: ${compactNumber(t)}`)
                    .join(' · ')
                  const lines = [
                    formatDate(cell.date),
                    `Sessions ${cell.sessions} · User ${cell.userMessages} · Asst ${cell.assistantMessages}`,
                    `Tokens ${compactNumber(cell.tokens)}`,
                    modelsLine,
                  ].filter(Boolean)
                  onHover({
                    x: r.left + r.width / 2,
                    y: r.top - 6,
                    label: lines.join('\n'),
                  })
                }}
                onMouseLeave={() => onHover(null)}
              />
            )
          })}
        </div>
      </div>

      {comparisonMul > 0 && (
        <div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--bg-surface);font-size:var(--fs-xs);color:var(--text-muted)">
          You've used {comparisonMul >= 1
            ? `~${comparisonMul.toFixed(comparisonMul >= 10 ? 0 : 1)}× more tokens than ${comparison.name}`
            : `about ${(comparisonMul * 100).toFixed(0)}% of ${comparison.name}`}.
        </div>
      )}
    </>
  )
}
