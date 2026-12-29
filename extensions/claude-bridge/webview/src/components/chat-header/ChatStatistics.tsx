import { Button } from '../ui/Button'
import { useEffect, useRef, useState } from 'preact/hooks'
import { costByTab } from '../../signals/session-usage'
import { engineName } from '../../lib/engine-icon'

// Made for the opened panel: the first formatter of a page loads the locale data.
let numbers: Intl.NumberFormat | undefined
const written = (value: number): string => (numbers ??= new Intl.NumberFormat()).format(value)

export function ChatStatistics({ tabId }: { tabId: string }) {
  const [open, setOpen] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  const stats = open ? costByTab.value.get(tabId)?.statistics : undefined
  useEffect(() => {
    if (open) panel.current?.scrollIntoView?.({ block: 'nearest' })
  }, [open, !!stats])

  return <div class="session-statistics" ref={panel}>
    <Button size="bare" aria-expanded={open} onClick={() => setOpen(!open)}>
      <i class="fas fa-chart-column" aria-hidden="true" />Chat statistics
      <i class={open ? 'fas fa-chevron-up' : 'fas fa-chevron-down'} aria-hidden="true" />
    </Button>
    {open && (stats ? <section aria-label="Chat statistics">
      {stats.updating && <div role="status">Updating…</div>}
      <dl>
        <dt>Messages</dt><dd>{written(stats.userMessages + stats.assistantMessages)}</dd>
        <dt>You</dt><dd>{written(stats.userMessages)}</dd>
        <dt>Assistant</dt><dd>{written(stats.assistantMessages)}</dd>
        <dt>Tool calls</dt><dd>{written(stats.toolCalls)}</dd>
        <dt>Compactions</dt><dd>{written(stats.compactions)}</dd>
        <dt>Tokens used</dt><dd>{stats.tokens == null ? 'Unavailable' : written(stats.tokens)}</dd>
        <dt>Engines</dt><dd>{stats.engines.map(id => engineName(id)).join(', ') || '—'}</dd>
      </dl>
    </section> : <div role="status">No statistics received for this chat yet.</div>)}
  </div>
}
