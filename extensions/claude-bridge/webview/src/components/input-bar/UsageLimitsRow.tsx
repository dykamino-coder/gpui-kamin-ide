import type { JSX } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { activeTabId, tabs } from '../../signals/tabs'
import { usageByTab, usageForEngine } from '../../signals/session-usage'
import { engineInfo } from '../../signals/agent'
import { LEGACY_ENGINE } from '@kamin/bridge-contracts/types'
import { formatPercent, usageItems } from '../../lib/usage-format'
import type { UsageLevel } from '../../lib/usage-format'
import { SessionStats } from '../chat-header/SessionStats'
import { CHIP_HEIGHT, CHIP_LABEL_STYLE, CHIP_STYLE, METER_TRACK_STYLE, meterFillStyle } from './usage-chip'

/** Top padding + one chip: the row keeps this height before its data arrive,
 *  so a late usage snapshot does not push the chat input up. */
const ROW_PADDING_TOP = 9
const ROW_PADDING_X = 6
const GAP = 18
export const ROW_HEIGHT = ROW_PADDING_TOP + CHIP_HEIGHT

const NO_PLAN_DATA = 'ChatGPT plan limits have not been reported to this chat. The Bridge dashboard shows the account limits.'

const FILL: Record<UsageLevel, string> = {
  ok: 'var(--accent-primary)',
  warn: 'var(--accent-yellow)',
  high: 'var(--accent-red)',
}

const VALUE: Record<UsageLevel, string> = {
  ok: 'var(--text-secondary)',
  warn: 'var(--accent-yellow)',
  high: 'var(--accent-red)',
}

/** Row under the chat input: 5-hour and 7-day subscription limits (% used,
 *  time to reset) from the CLI status line, then the session's context fill,
 *  tokens, cost and the Compact button (SessionStats). Each value has
 *  a thin meter coloured by level; when the values do not fit on one line
 *  the meters are dropped (the coloured numbers stay) and come back once the
 *  row is wide enough again. API-key sessions never get `rate_limits`, so they
 *  show only the session values. */
export function UsageLimitsRow(): JSX.Element | null {
  const tabId = activeTabId.value
  const engine = tabId ? (tabs.value.find(t => t.id === tabId)?.engine ?? LEGACY_ENGINE) : LEGACY_ENGINE
  // Only the snapshot of the agent the chat runs now: after a switch to
  // ChatGPT the Claude plan windows are not this chat's limits.
  const usage = tabId ? usageForEngine(usageByTab.value.get(tabId), engine) : undefined
  // Re-render each minute so "in 42m" counts down between snapshots.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!usage) return
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [usage])

  const rowRef = useRef<HTMLDivElement>(null)
  const [meters, setMeters] = useState(true)
  // Width the row needed the last time it was measured WITH meters.
  const fullWidth = useRef(0)
  const fit = (): void => {
    const row = rowRef.current
    if (!row) return
    if (meters) {
      fullWidth.current = [...row.children].reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
        + Math.max(0, row.children.length - 1) * GAP + ROW_PADDING_X * 2
      if (fullWidth.current > row.clientWidth) setMeters(false)
    } else if (row.clientWidth >= fullWidth.current) {
      setMeters(true)
    }
  }
  // After every render: the numbers and the Compact pill change the width.
  useLayoutEffect(fit)
  useEffect(() => {
    const row = rowRef.current
    if (!row || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(fit)
    ro.observe(row)
    return () => ro.disconnect()
  })

  if (!tabId) return null
  // Context comes from SessionStats (tokens + compact action); the CLI's own
  // context percentage would only duplicate it.
  const items = usageItems(usage, now).filter(item => item.key !== 'context')
  // An engine whose plan windows come from the server (registry
  // `saysNoPlanLimits`) says when there are none instead of leaving the slot
  // to look like "no limits" (or to another agent's numbers).
  const noPlanData = engineInfo(engine).saysNoPlanLimits && items.length === 0

  return (
    <div
      ref={rowRef}
      class="usage-limits-row"
      data-testid="usage-limits-row"
      style={`
        display:flex;flex-wrap:wrap;align-items:center;gap:4px ${GAP}px;
        padding:${ROW_PADDING_TOP}px ${ROW_PADDING_X}px 0;min-height:${ROW_HEIGHT}px;
        max-width:var(--chat-max-width);width:100%;margin:0 auto;box-sizing:border-box;
        font-size:var(--fs-xs);line-height:1;color:var(--text-muted);
        font-variant-numeric:tabular-nums;
        white-space:nowrap;
      `}
    >
      {items.map(item => (
        <span key={item.key} data-tooltip={item.title} title={item.title} style={CHIP_STYLE}>
          <span style={CHIP_LABEL_STYLE}>{item.label}</span>
          {meters && (
            <span aria-hidden="true" style={METER_TRACK_STYLE}>
              <span style={meterFillStyle(item.percent, FILL[item.level])} />
            </span>
          )}
          <span style={`color:${meters || item.level === 'ok' ? VALUE[item.level] : FILL[item.level]};font-weight:500`}>{formatPercent(item.percent)}</span>
          {item.reset && (
            <span style="color:var(--text-muted);overflow:hidden;text-overflow:ellipsis">{item.reset}</span>
          )}
        </span>
      ))}
      {noPlanData && (
        <span data-testid="usage-plan-no-data" data-tooltip={NO_PLAN_DATA} title={NO_PLAN_DATA} style={CHIP_STYLE}>
          <span style={CHIP_LABEL_STYLE}>plan</span>
          <span>no data</span>
        </span>
      )}
      <SessionStats variant="pills" meters={meters} />
    </div>
  )
}
