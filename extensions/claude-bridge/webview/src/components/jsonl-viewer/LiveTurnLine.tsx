import type { JSX } from 'preact'
import { useLayoutEffect } from 'preact/hooks'
import type { ToolResultMap } from '../../lib/tool-result-cache'
import { streamRetry } from '../../signals/stream-retry'
import { chooseTurnSteps, isTurnStepsOpen, turnStepsOpen } from '../../signals/turn-steps'
import { tabActivity } from '../../signals/ui'
import type { LiveTurn } from './live-turn'
import { TURN_STEPS, type TurnStepsEntry as Fold } from './turn-steps'
import { TurnStepsEntry } from './TurnStepsEntry'

/** The CLI's own status line without its spinner glyph and seconds, which it
 *  prints every few seconds only. */
export function statusText(raw: string | undefined): string {
  return (raw ?? '').replace(/\(\d+s\b[^)]*\)/g, '').replace(/^[\s.·…✢✳✶✻✽*]+|[\s·]+$/g, '')
}

/** The running turn's only activity line, last in the feed. It stays mounted
 *  for the whole turn, so its text changes and its place does not. It reads the
 *  per-second signals itself: they must not redraw the feed. */
export function LiveTurnLine({ tabId, live, compacting, toolResults }: {
  tabId: string; live?: LiveTurn; compacting: boolean; toolResults?: ToolResultMap
}): JSX.Element {
  const fold = live?.fold
  const foldKey = fold ? String(fold.uuid) : undefined
  const key = live?.key ?? 'live'
  const choice = turnStepsOpen.value.get(key)
  const open = (foldKey === undefined ? undefined : turnStepsOpen.value.get(foldKey)) ?? isTurnStepsOpen(key)
  // The choice belongs to the turn while it runs and to each of its folds after.
  useLayoutEffect(() => {
    if (foldKey !== undefined && choice !== undefined && !turnStepsOpen.peek().has(foldKey)) chooseTurnSteps([foldKey], choice)
  }, [foldKey, choice])
  const retry = streamRetry.value.get(tabId)
  const label = compacting ? 'Compacting conversation…'
    : retry ?? live?.label ?? (statusText(tabActivity.value.get(tabId)?.rawTitle) || 'Working')
  const steps = [...(fold?._stepEntries ?? []), ...(live?.streaming ?? [])]
  const entry: Fold = {
    type: TURN_STEPS, uuid: foldKey ?? key, _stepEntries: steps,
    _turnSteps: fold?._turnSteps ?? { turn: key, steps: 0, failed: 0, running: true, current: label },
  }
  return <div data-live-turn={key} data-row-key={foldKey}>
    <TurnStepsEntry entry={entry} toolResults={toolResults} live={{
      label: label[0]!.toUpperCase() + label.slice(1), open,
      preview: compacting || retry ? undefined : live?.preview,
      waiting: !!live?.waiting && !compacting && !retry,
      onToggle: () => chooseTurnSteps(foldKey === undefined ? [key] : [key, foldKey], !open),
    }} />
  </div>
}
