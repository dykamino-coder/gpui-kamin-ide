import type { JSX } from 'preact'
import { NoticeLine } from './NoticeLine'
import { plainNotice, serviceLabel, singleLineNotice, endedPromptLine, systemEntryDraws } from '@kamin/bridge-client/chat-view'
import { hasCliXmlTags } from './cli-xml'
import type { JsonlEntryData } from '../../types/jsonl'
import { CliXmlContent } from './CliXmlContent'
import { JsonlTimestamp } from './JsonlTimestamp'
import { engineInfo, namingModels } from '../../signals/agent'
import { modelOption } from '@kamin/bridge-client/composer'
import { bundledModelName, entryOf } from '@kamin/bridge-client/transcript'
import { engineName } from '../../lib/engine-icon'
import { EngineIcon } from '../common/EngineIcon'
import { HookSummary } from './HookSummary'
import { formatElapsed } from './compaction-time'
import { TurnErrorNotice } from './TurnErrorNotice'
import './system-divider.css'

function formatNumber(n: number | undefined): string {
  if (n === undefined || n === null) return '—'
  return n.toLocaleString('en-US')
}

function CompactBoundary({ entry }: { entry: JsonlEntryData }): JSX.Element {
  // The full Pre-compact summary card always follows this boundary in
  // the stream — there's no need for a wordy explanation here. Render
  // a single dense divider line with the actual metrics so the user
  // sees "what happened, by how much" at a glance and the verbose
  // explanation lives in the summary card itself.
  const meta = entry.compactMetadata ?? {}
  // The CLI writes `preTokens`/`postTokens` (verified on real 2.1.x transcripts).
  // This card read `preCompactTokenCount`/`postCompactTokenCount` — names that
  // never existed in the data — so the before/after/reduction metrics were
  // ALWAYS undefined and the divider showed only "Conversation compacted".
  const pre = meta.preTokens
  const post = meta.postTokens
  const trigger = meta.trigger
  const reduction = pre && post ? Math.max(0, 100 - Math.round((post / pre) * 100)) : null
  const parts: JSX.Element[] = []
  if (trigger) parts.push(<span>{trigger === 'auto' ? 'automatic' : trigger}</span>)
  if (pre !== undefined && post !== undefined) parts.push(<span>{formatNumber(pre)} → <span style="color:var(--text-primary)">{formatNumber(post)}</span> tokens</span>)
  else if (pre !== undefined || post !== undefined) parts.push(<span>{pre !== undefined ? 'before' : 'after'}: {formatNumber(pre ?? post)} tokens</span>)
  if (reduction) parts.push(<span style="color:var(--accent-green)">−{reduction}%</span>)
  if (meta.durationMs) parts.push(<span>{formatElapsed(meta.durationMs)}</span>)

  return (
    <div
      class="jsonl-entry system-divider"
    >
      <i class="fas fa-compress" style="font-size:13px;color:var(--text-secondary)" />
      <span style="color:var(--text-secondary);font-weight:600">Conversation compacted</span>
      {parts.length > 0 && (
        <span class="system-divider-metrics">
          {parts.map((p, i) => <span key={i} style="color:var(--text-muted)">{p}</span>)}
        </span>
      )}
      {entry.timestamp && (
        <span class="system-divider-time"><JsonlTimestamp timestamp={entry.timestamp} /></span>
      )}
    </div>
  )
}

/** Where the chat moved to the other agent (server: conversation/unified-log.ts
 *  writes `→ <model>`). The model's selector name when known. */
export function switchName(entry: JsonlEntryData): string {
  const model = (entry as { model?: unknown }).model
  const engine = (entry as { engine?: unknown }).engine
  // The model's entry in the list of the engine the chat moved to, or in the
  // last list it reported (a reopened chat before it connects).
  const info = engineInfo(engine)
  const listed = typeof model === 'string' ? entryOf(model, namingModels(info.id)) : undefined
  const known = listed ? modelOption(listed, info) : undefined
  const fallback = typeof entry.content === 'string' ? entry.content.replace(/^→\s*/, '') : ''
  const cold = typeof model === 'string' && (!fallback || fallback === model) ? bundledModelName(info.id, model) : undefined
  return known?.name ?? cold ?? plainNotice(fallback, engineName(engine))
}

function EngineSwitch({ entry }: { entry: JsonlEntryData }): JSX.Element {
  const label = switchName(entry)
  const engine = entry.engine
  return (
    <div
      class="jsonl-entry system-divider"
      data-engine-switch={typeof engine === 'string' ? engine : undefined}
    >
      <EngineIcon engine={engine} size={10} />
      <span class="system-divider-model" title={label}>→ {label}</span>
      {entry.timestamp && (
        <span class="system-divider-time"><JsonlTimestamp timestamp={entry.timestamp} /></span>
      )}
    </div>
  )
}

function AwaySummaryBlock({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  const content = plainNotice(entry.content)
  if (!content.trim()) return null
  return (
    <div class="jsonl-entry jsonl-entry-system">
      <div class="entry-role">
        <i class="fas fa-moon" style="font-size:13px;color:var(--accent-primary)" />
        {' '}
        <span style="color:var(--accent-primary);font-weight:600">Away summary</span>
        {' '}
        {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
      </div>
      <div style="padding:8px 12px;background:var(--bg-sidebar);border:1px solid var(--ring-soft);border-radius:var(--radius-md);margin-top:4px;color:var(--text-primary);font-size:var(--fs-sm);line-height:1.55;white-space:pre-wrap">{content}</div>
    </div>
  )
}

function PermissionsResetLine({ entry }: { entry: JsonlEntryData }): JSX.Element {
  return (
    <div
      class="jsonl-entry system-divider"
      data-permissions-reset=""
    >
      <i class="fas fa-shield-halved" style="font-size:13px;color:var(--text-secondary)" />
      <span style="color:var(--text-secondary)">{plainNotice(entry.content, 'Chat permissions were reset')}</span>
      {entry.timestamp && (
        <span class="system-divider-time"><JsonlTimestamp timestamp={entry.timestamp} /></span>
      )}
    </div>
  )
}

export function SystemEntry({ entry }: { entry: JsonlEntryData }): JSX.Element | null {
  // Shared with JsonlEntry (entry-draws.ts): the branches below never draw a
  // row this rejects, and JsonlEntry does not mount it at all.
  if (!systemEntryDraws(entry)) return null
  if (entry.subtype === 'compact_boundary') return <CompactBoundary entry={entry} />
  if (entry.subtype === 'engine_switch') return <EngineSwitch entry={entry} />
  if (entry.subtype === 'away_summary') return <AwaySummaryBlock entry={entry} />
  if (entry.subtype === 'hook_summary') return <HookSummary entry={entry} />
  if (entry.subtype === 'permissions_reset') return <PermissionsResetLine entry={entry} />
  // turn_duration / other meta subtypes are CLI timing bookkeeping — hide.
  if (entry.subtype === 'turn_duration') return null
  if (entry.subtype === 'api_error' || entry.subtype === 'task_notification' || singleLineNotice(entry)) return <NoticeLine entry={entry} />
  const ended = endedPromptLine(entry)
  const command = typeof entry.content === 'string' && hasCliXmlTags(entry.content) && /<(?:command-name|bash-input|(?:local-command|bash)-std)/.test(entry.content)
  if (!ended && !command && entry.level !== 'warning' && entry.level !== 'error') return <NoticeLine entry={entry} />
  const content = ended ?? (command ? entry.content! : serviceLabel(entry))
  if (entry.level === 'error') return <TurnErrorNotice entry={entry} text={content.trim()} />

  // The muted row already reads as a status line: no "System" caption over it.
  return (
    <div class="jsonl-entry jsonl-entry-system">
      <div class="entry-role">
        {entry.level === 'warning'
          ? <i class="fas fa-triangle-exclamation" style="font-size:13px;color:var(--accent-yellow)" role="img" aria-label="Warning" />
          : <i class="fas fa-gear" style="font-size:13px;color:var(--text-disabled)" aria-hidden="true" />}
        {' '}
        {entry.timestamp && <JsonlTimestamp timestamp={entry.timestamp} />}
      </div>
      {ended === undefined && command
        ? <CliXmlContent text={content} />
        : <div class="entry-text" style={{ color: entry.level === 'warning' ? 'var(--text-secondary)' : 'var(--text-muted)' }}>{content}</div>
      }
    </div>
  )
}
