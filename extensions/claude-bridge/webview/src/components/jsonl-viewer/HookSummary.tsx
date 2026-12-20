import type { JSX } from 'preact'
import type { JsonlEntryData } from '../../types/jsonl'
import { JsonlTimestamp } from './JsonlTimestamp'
import { engineName } from '../../lib/engine-icon'
import { EngineIcon } from '../common/EngineIcon'

interface Item {
  kind?: string
  event?: string
  source?: string
  reason?: string
  engine?: string
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`
}

/** The hooks and configuration components one engine start cannot honour
 *  (server: hooks/hook-notices.ts). One quiet line, the list on demand; the
 *  same for every engine. */
export function HookSummary({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const raw = (entry as { hookSummary?: unknown }).hookSummary
  const items = (Array.isArray(raw) ? raw : []).filter((i): i is Item => !!i && typeof i === 'object')
  if (!items.length) return null
  const engine = (entry as { engine?: unknown }).engine
  const ended = items.filter((i) => i.kind === 'session-end')
  const hooks = items.filter((i) => i.kind !== 'component' && i.kind !== 'session-end').length
  const components = items.length - hooks - ended.length
  const endedOn = ended[0]?.engine
  const title = [
    hooks ? `${plural(hooks, 'hook')} won't run${typeof engine === 'string' ? ` on ${engineName(engine)}` : ''}` : '',
    components ? `${plural(components, 'configuration component')} skipped` : '',
    ended.length
      ? `${plural(ended.length, 'SessionEnd hook')} did not finish${typeof endedOn === 'string' ? ` on ${engineName(endedOn)}` : ''}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <details class="jsonl-entry hook-summary" data-hook-summary={typeof engine === 'string' ? engine : ''}>
      {/* The same divider as the engine switch it belongs to. */}
      <summary class="hook-summary-line">
        <span class="hook-summary-rule" />
        {typeof engine === 'string' && <EngineIcon engine={engine} size={10} />}
        <span class="hook-summary-title">{title}</span>
        <i class="fas fa-chevron-right hook-summary-chevron" />
        {entry.timestamp && (
          <span class="hook-summary-time"><JsonlTimestamp timestamp={entry.timestamp} /></span>
        )}
        <span class="hook-summary-rule hook-summary-rule-end" />
      </summary>
      <ul class="hook-summary-list">
        {items.map((item, i) => (
          <li key={i}>
            <span class="hook-summary-name">{item.event ?? item.source}</span>
            {item.event && <span class="hook-summary-source"> · {item.source}</span>}
            <span class="hook-summary-reason"> — {item.reason}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}
