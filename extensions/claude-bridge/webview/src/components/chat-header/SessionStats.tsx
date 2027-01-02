import { Button } from '../ui/Button'
import { compactNumber } from '@kamin/bridge-contracts/number-format'
import type { JSX } from 'preact'
import { costKey, recentCost } from '../../lib/recent-cost'
import { useComputed } from '@preact/signals'
import { getJsonlEntries, getJsonlStructureVersion } from '../../signals/jsonl'
import { activeTabId, tabs } from '../../signals/tabs'
import { compactSegments, activeSegmentIdx } from '../../signals/compact-segments'
import { replayProgressByTab } from '../../signals/replay-progress'
import { noUsageBefore } from '../../signals/tab-load'
import { costByTab, usageByTab, usageForEngine } from '../../signals/session-usage'
import { useBridge } from '../../hooks/useBridge'
import { computeContextStats } from '../../utils/session-cost'
import { costDisplay, NO_COST_DATA, type CostPart } from '../../utils/cost-display'
import { EngineIcon } from '../common/EngineIcon'
import { engines } from '../../signals/agent'
import { CHIP_LABEL_STYLE, CHIP_STYLE, METER_TRACK_STYLE, meterFillStyle } from '../input-bar/usage-chip'

// Pressure bands use the auto-compact policy when available. The displayed
// percentage always measures occupancy of the full model window.
const WARN_PCT = 70
const DANGER_PCT = 90

// Instructions piped after `/compact` when the user clicks Compact. `/compact
// [instructions]` steers the SUMMARY the CLI writes over the conversation — it
// does NOT run tools, so it can't write a file to disk; anything asking it to
// "save to a directory" is silently ignored. So these guide the summary toward a
// clean hand-off instead: what a fresh agent needs to continue, artifacts by
// reference not copy, secrets redacted.
// The last count (see useComputed below). One tab is active, so one entry is enough.
const statsCache: { key: string; value: ReturnType<typeof computeContextStats> | null } = {
  key: '',
  value: null,
}

/** Room for "98%" and for "98.7K": a growing count does not push what follows. */
const PERCENT_ROOM = 'min-width:3ch;text-align:right'
const COUNT_ROOM = 'min-width:5ch'

const HANDOFF_COMPACT_INSTRUCTIONS =
  "Summarise this conversation as a hand-off for a fresh agent to continue the work. " +
  "Capture the current goal, what is done, what is in progress, and the immediate next step. " +
  "Reference specs, plans, commits, diffs and files by path or identifier rather than restating them. " +
  "Include a short \"suggested skills\" note for what the next agent should invoke. " +
  "Redact any secrets, tokens, or personal data."

/** Compact horizontal stats strip: current-turn context usage bar +
 *  cumulative session cost. Wedged into the chat header so it's always
 *  visible without pulling focus. Click the "Compact" button to pipe a
 *  `/compact` slash command straight to the PTY when context is high. */
export function SessionStats({ variant = 'strip' }: { variant?: 'strip' | 'pills' } = {}): JSX.Element | null {
  const bridge = useBridge()

  const restoredKey = useComputed(() => {
    const id = activeTabId.value
    if (id && !costByTab.value.has(id)) return costKey(tabs.value.find(t => t.id === id))
  })
  const saved = useComputed(() => recentCost(restoredKey.value))
  const stats = useComputed(() => {
    const id = activeTabId.value
    if (!id) return null
    const allEntries = getJsonlEntries(id)
    // Counted anew only when the STRUCTURE changes: usage comes with a new
    // record, never with a piece of streamed text. The computed runs on every
    // flush and would go through the whole segment in each frame (the same
    // way as segCache in compact-segments).
    const replayingNow = replayProgressByTab.value.get(id) != null
    const segIdxNow = replayingNow ? 0 : activeSegmentIdx.value
    const tab = tabs.value.find(t => t.id === id)
    const model = tab?.model
    // Only the active engine's snapshot can describe its current window.
    const usage = usageForEngine(usageByTab.value.get(id), tab?.engine)
    const session = usage
    // The registry's price tables price other engines' lines (session-cost.ts).
    const tables = engines.value.map(info => `${info.id}:${info.pricing ?? ''}`).join(',')
    // The conversation's cost as the server folds its whole journal; the page
    // sums its loaded records only for a server that does not publish it.
    const serverCost = costByTab.value.get(id) ?? saved.value
    const key = `${JSON.stringify(serverCost ?? null)}|${id}|${getJsonlStructureVersion(id)}|${segIdxNow}|${replayingNow}|${model ?? ''}|${session?.autoCompactAt ?? ''}|${session?.contextWindowSize ?? ''}|${session?.contextTokens}|${session?.engine ?? ''}|${session?.observedAt ?? ''}|${tables}`
    if (statsCache.key === key) return statsCache.value
    // While the transcript is still replaying, the segment set and every
    // boundary index are in flux (reverse-load prepends older history), so a
    // segment-scoped stat visibly JUMPS between compacts and the number churns.
    // Bypass segmentation during replay: compute over the resident store as the
    // live segment — a value that only converges, never leaps to an old compact.
    // Context follows the selected segment. Cost always uses the full journal,
    // including earlier reports that establish a cumulative conversation total.
    const segs = replayingNow ? [] : compactSegments.value
    const segIdx = segIdxNow
    const range = segs.length > 0 ? segs[segIdx] : null
    const entries = range ? allEntries.slice(range.from, range.to) : allEntries
    // The live "Current" segment (the last one, or the whole session when there
    // are no compactions) reflects the CURRENT window; an archived one its peak.
    const isLiveSegment = segs.length === 0 || segIdx === segs.length - 1
    const out = computeContextStats(entries, isLiveSegment, model, session, undefined, allEntries, serverCost)
    statsCache.key = key
    statsCache.value = out
    return out
  })

  const s = stats.value
  if (!s) return null

  // Reverse replay loads newer reports before the usage they cover. A page
  // summing its own records shows a placeholder until history has settled.
  const replayingId = activeTabId.value
  const costSettling = replayingId && !costByTab.value.has(replayingId) && !saved.value &&
    (replayProgressByTab.value.get(replayingId) != null || (getJsonlEntries(replayingId)[0]?._pos ?? 0) > (noUsageBefore.value.get(replayingId) ?? 0))

  const pressure = s.pct === null ? null : s.pct * 100 / (s.autoCompactPercent || 100)
  const band = pressure !== null && pressure >= DANGER_PCT ? 'danger' : pressure !== null && pressure >= WARN_PCT ? 'warn' : 'ok'
  // Only highlight when we're approaching the limit. Below the warn band
  // the bar is just a muted progress indicator — colour is reserved for
  // signal ("getting close" / "about to auto-compact").
  const barColor = band === 'danger'
    ? 'var(--accent-red)'
    : band === 'warn'
      ? 'var(--accent-orange)'
      : 'var(--text-muted)'
  const pctColor = band === 'ok' ? 'var(--text-secondary)' : barColor
  const cost = costDisplay(s)
  if (saved.value) cost.tooltip = 'Last total from the Bridge server. ' + cost.tooltip

  function sendCompact(): void {
    const id = activeTabId.value
    if (!id) return
    // `/compact <instructions>` steers the summary toward a clean hand-off
    // where the engine takes instructions (Claude does; ChatGPT summarizes by its own rules).
    // submitText delegates clear/paste/Enter ordering to the server coordinator.
    bridge.submitText(id, `/compact ${HANDOFF_COMPACT_INSTRUCTIONS}`)
  }

  const limitNote = (s.limitSource === 'model' ? ' (estimated window)' : '') +
    (s.autoCompactPercent === null ? '' : `; auto-compact at ${s.autoCompactPercent}%`)
  // Every engine reports its own count of its window (Claude's status line,
  // codex's token report, agy's status line): one reading, shown alike.
  const approximate = s.freshness === 'compact'
  // No count yet (an agent switch, a compaction, no connection): one word, in the
  // room of the meter and the numbers, so nothing moves when they come.
  const contextText = s.used === null ? 'Context pending' : `${approximate ? '≈' : ''}${compactNumber(s.used)}`
  const contextTooltip = s.freshness === 'switch'
    ? 'Switched agent: its context shows after its first answer.'
    : s.freshness === 'pending' || s.used === null
    ? 'Waiting for the agent to report its context usage.'
    : s.freshness === 'compact'
      ? `Post-compact context ≈ ${compactNumber(s.used)} / ${compactNumber(s.limit)}; waiting for the next model usage.`
      : `Context: ${compactNumber(s.used)} / ${compactNumber(s.limit)}${limitNote}`

  const compact = band !== 'ok' && (
    <Button size="compact" icon="fa-compress" onClick={sendCompact}
      title="Summarize the conversation now to free up context, before the agent does it on its own">
      Compact
    </Button>
  )

  if (variant === 'pills') {
    // Pills for the row under the chat input (UsageLimitsRow): context meter +
    // tokens, cost, and Compact once the context is in the warn band. The row
    // hides the meters when the pills do not fit on one line.
    const meterColor = band === 'ok' ? 'var(--accent-primary)' : barColor
    const costText = costSettling ? '…' : cost.text
    return (
      <>
        <span class="usage-context" data-tooltip={contextTooltip} title={contextTooltip} style={`${CHIP_STYLE};flex:1 1 auto`}>
          <span style={CHIP_LABEL_STYLE}>Context</span>
          {s.used === null ? (
            <span style="position:relative;display:inline-flex;align-items:center;gap:7px">
              <span style="position:absolute;left:0">pending</span>
              <span class="usage-meter" style={`${METER_TRACK_STYLE};visibility:hidden`} />
              <span style={`font-weight:500;${PERCENT_ROOM}`} />
              <span style={COUNT_ROOM} />
            </span>
          ) : <>
            {s.pct !== null && (
              <span class="usage-meter" aria-hidden="true" style={METER_TRACK_STYLE}>
                <span style={meterFillStyle(s.pct, meterColor)} />
              </span>
            )}
            {s.pct !== null && (
              <span style={`color:${pctColor};font-weight:500;${PERCENT_ROOM}`}>{approximate ? '≈' : ''}{s.pct}%</span>
            )}
            <span style={COUNT_ROOM}>{contextText}</span>
          </>}
        </span>
        <span
          data-tooltip={costSettling ? 'Session cost finalises once history finishes loading' : cost.tooltip}
          title={costSettling ? 'Session cost finalises once history finishes loading' : cost.tooltip}
          style={CHIP_STYLE}
        >
          {costSettling
            ? <span>{costText}</span>
            : <CostAmounts parts={cost.parts} agents={cost.agents} />}
        </span>
        {compact}
      </>
    )
  }

  return (
    <div
      class="session-stats"
      data-tooltip={`${contextTooltip} · ${costSettling ? 'Session cost: calculating…' : `${cost.tooltip}: ${cost.text}`}`}
      style="display:inline-flex;align-items:center;gap:8px;font-size:var(--fs-xs);color:var(--text-muted);line-height:1;font-variant-numeric:tabular-nums"
    >
      {s.pct !== null && <div style="width:60px;height:4px;background:var(--bg-surface);border-radius:var(--radius-xs);overflow:hidden;flex-shrink:0">
        <div
          style={`width:${s.pct}%;height:100%;background:${barColor};transition:width var(--transition-slow);border-radius:var(--radius-xs)`}
        />
      </div>}
      {s.pct !== null && <span style={`color:${pctColor};font-weight:600`}>{approximate ? '≈' : ''}{s.pct}%</span>}
      {s.pct !== null && <span style="color:var(--text-disabled)">·</span>}
      <span>{contextText}</span>
      <span style="color:var(--text-disabled)">·</span>
      {costSettling
        ? <span style="color:var(--text-disabled)" title="Session cost finalises once history finishes loading">…</span>
        : <span title={cost.tooltip}><CostAmounts parts={cost.parts} agents={cost.agents} /></span>}
      {compact}
    </div>
  )
}

/** Each amount after its agent's icon: "[Claude] $0.27 · [GPT] $0.09".
 *  Tabular digits and a minimum width per amount keep the chip from
 *  shifting while a sum grows. */
export function CostAmounts({ parts, agents }: { parts: CostPart[]; agents?: string }): JSX.Element {
  if (!parts.length) return <span data-cost-empty>{NO_COST_DATA}</span>
  return (
    <span style="display:inline-flex;align-items:center;gap:4px;font-variant-numeric:tabular-nums;min-width:0">
      {parts.map((p, i) => (
        <span key={`${p.engine}-${i}`} data-cost-engine={p.engine} style="display:inline-flex;align-items:center;gap:3px">
          {i > 0 && <span style="color:var(--text-disabled)">·</span>}
          <EngineIcon engine={p.engine} size={12} />
          <span style="min-width:4ch;color:var(--text-secondary);font-weight:500">{p.text}</span>
        </span>
      ))}
      {agents && <span data-cost-agents style="color:var(--text-muted);white-space:nowrap">agents {agents}</span>}
    </span>
  )
}
