// Right-column hook detail card extracted from ActiveHooks.tsx
// (Sprint 5 / Stage E1).

import type { JSX } from 'preact'
import type { ExtensionSource } from '@kamin/bridge-contracts/extension-source'
import { hookSupportRow, isHookEvent } from '@kamin/bridge-contracts/hook-events'
import { HookEventSupport } from './HookEventSupport'
import { eventDescription, matchDescription } from './hook-display'
import { EventChip, TypeChip, HostChip, SourceChip, resolveDisplayHost } from './HookChips'

export interface FlatHookHandler {
  type: string
  command?: string
  args?: string[]
  prompt?: string
  url?: string
  host?: string
  if?: string
  timeout?: number
  shell?: string
}

export interface FlatHook {
  id?: string
  effectiveHost?: 'local' | 'server' | 'http'
  event: string
  matcherIdx: number
  matcher?: string
  handler: FlatHookHandler
  source: { kind: string; from?: ExtensionSource; pluginId?: string; manifestPath?: string; projectPath?: string }
  /** Turned off: no chat runs it. */
  off?: boolean
}

interface Props {
  fh: FlatHook
  editable: boolean
  showTest: boolean
  onToggleTest: () => void
  onEdit: () => void
  onDelete: () => void
  /** A hook of Claude Code, which Bridge only reads. */
  foreign?: { enabled: boolean; onToggle: () => void; onCopy: () => void }
}

function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }): JSX.Element {
  return (
    <div style="display:grid;grid-template-columns:minmax(80px, 30%) minmax(0,1fr);gap:var(--space-3);align-items:baseline">
      <span style="font-size:var(--fs-sm);color:var(--text-secondary);font-weight:600">{label}</span>
      <span style={`overflow-wrap:anywhere;font-size:var(--fs-base);color:var(--text-primary)${mono ? ';font-family:var(--font-mono);word-break:break-all' : ''}`}>{value}</span>
    </div>
  )
}

const FOREIGN_BUTTON = 'padding:8px 16px;background:var(--bg-surface);color:var(--text-primary);border:none;border-radius:var(--radius-sm);cursor:pointer;font-weight:600'

/** Why Edit and Delete are off, and where the hook can be changed. */
function readOnlyReason(source: FlatHook['source'], foreign: boolean): string {
  if (foreign) return 'This hook comes from Claude Code. Copy it to Bridge to edit it, or turn it off here.'
  if (source.kind === 'plugin') return 'Read-only: this hook comes from a plugin. Edit its source file or uninstall the plugin.'
  if (source.kind === 'project') return 'Read-only: this hook comes from the project. Edit its source file.'
  if (source.kind === 'user') return 'Read-only: this hook is not in the user settings loaded here.'
  return 'Read-only: this hook comes with Bridge.'
}

export function HookDetail({ fh, editable, showTest, onToggleTest, onEdit, onDelete, foreign }: Props): JSX.Element {
  const handler = fh.handler
  const summary = handler.command || handler.prompt || handler.url || '(no body)'
  const sourceLabel = fh.source.pluginId ? `Plugin: ${fh.source.pluginId}`
    : fh.source.projectPath ? `Project: ${fh.source.projectPath}`
    : fh.source.kind === 'user' ? (foreign ? 'Claude Code (~/.claude/settings.json)' : 'User-global (~/.kbridge/settings.json)')
    : fh.source.kind === 'bridge' ? 'Bridge built-in'
    : fh.source.kind === 'library' ? 'Library template'
    : fh.source.kind

  return (
    <div style="display:flex;flex-direction:column;gap:var(--space-4);padding:var(--space-4) var(--space-5);height:100%;overflow-y:auto">
      <header style="display:flex;align-items:center;gap:var(--space-2);flex-wrap:wrap">
        <EventChip event={fh.event} />
        <TypeChip type={handler.type} />
        <HostChip host={fh.effectiveHost ?? resolveDisplayHost(fh.event, fh.matcher, handler)} />
        <SourceChip source={fh.source} />
      </header>

      <Field label="When" value={eventDescription(fh.event)} />
      <Field label="Applies to" value={matchDescription(fh.event, fh.matcher)} />
      {fh.matcher && <Field label="Matcher" value={fh.matcher} mono />}
      <Field label="Source" value={sourceLabel} mono />
      {handler.shell && handler.type === 'command' && <Field label="Shell" value={handler.shell} />}
      <Field label="Timeout" value={`${handler.timeout ?? 600}s`} />
      {handler.if && <Field label="If condition" value={handler.if} mono />}
      {handler.host && handler.type === 'command' && <Field label="Configured host" value={handler.host} />}

      <div>
        <div style="font-size:var(--fs-sm);color:var(--text-secondary);font-weight:600;margin-bottom:6px">
          {handler.type === 'command' ? 'Command' : handler.type === 'prompt' || handler.type === 'agent' ? 'Prompt' : 'URL'}
        </div>
        <pre style="
          margin:0;background:var(--bg-base);border-radius:var(--radius-sm);
          padding:var(--space-3);font-family:var(--font-mono);font-size:var(--fs-sm);
          color:var(--text-primary);white-space:pre-wrap;word-break:break-word;
          border:1px solid var(--bg-surface);
        ">{summary}</pre>
      </div>

      {handler.type === 'command' && !!handler.args?.length && (
        <Field label="Arguments" value={JSON.stringify(handler.args)} mono />
      )}
      {isHookEvent(fh.event) && (
        <div style="font-size:var(--fs-sm);color:var(--text-secondary)">
          <h4 style="margin:0 0 6px">Event support</h4>
          <HookEventSupport cells={hookSupportRow(fh.event)} />
        </div>
      )}

      {!editable && (
        <div data-hook-read-only style="font-size:var(--fs-sm);color:var(--text-secondary);line-height:var(--lh-base)">
          <i class="fas fa-lock" style="margin-right:6px" />{readOnlyReason(fh.source, !!foreign)}
        </div>
      )}

      <div style="display:flex;flex-wrap:wrap;gap:var(--space-2)">
        <button type="button" onClick={onToggleTest} style={`padding:8px 16px;background:${showTest ? 'var(--accent-yellow)' : 'var(--bg-surface)'};color:${showTest ? 'var(--bg-mantle)' : 'var(--accent-yellow)'};border:none;border-radius:var(--radius-sm);cursor:pointer;font-weight:600`}>
          <i class={`fas ${showTest ? 'fa-chevron-up' : 'fa-play'}`} /> {showTest ? 'Hide test' : 'Test'}
        </button>
        {foreign && (
          <>
            <button type="button" onClick={foreign.onCopy} style={FOREIGN_BUTTON}><i class="fas fa-copy" /> Copy to Bridge</button>
            <button type="button" onClick={foreign.onToggle} style={FOREIGN_BUTTON}>
              <i class="fas fa-power-off" /> {foreign.enabled ? 'Turn off' : 'Turn on'}
            </button>
          </>
        )}
        {!foreign && <><button type="button" onClick={onEdit} disabled={!editable}
          style={`padding:8px 16px;background:${editable ? 'var(--accent-primary)' : 'var(--bg-surface)'};color:${editable ? 'var(--bg-mantle)' : 'var(--text-disabled)'};border:none;border-radius:var(--radius-sm);cursor:${editable ? 'pointer' : 'not-allowed'};font-weight:600`}>
          <i class="fas fa-pen" /> Edit
        </button>
        <button type="button" onClick={onDelete} disabled={!editable}
          style={`margin-left:auto;padding:8px 16px;background:transparent;color:${editable ? 'var(--accent-red)' : 'var(--text-disabled)'};border:1px solid ${editable ? 'var(--accent-red)' : 'var(--bg-surface)'};border-radius:var(--radius-sm);cursor:${editable ? 'pointer' : 'not-allowed'};font-weight:600`}>
          <i class="fas fa-trash" /> Delete
        </button></>}
      </div>
    </div>
  )
}
