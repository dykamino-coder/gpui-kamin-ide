// Active hooks tab — 3-column list/detail of currently-installed hooks.
// Owns: data fetch, filter, selection, editor modal. Detail card and
// list-row rendering are in sibling modules to keep this thin.

import type { JSX } from 'preact'
import type { ForeignHook } from '@kamin/bridge-contracts/api-hooks'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeTabId, tabs } from '../../../signals/tabs'
import { useBridge } from '../../../hooks/useBridge'
import { readPanelCache, writePanelCache } from '../../../lib/panel-cache'
import { EmptyState } from '../../ui/EmptyState'
import { PanelError } from '../../ui/PanelError'
import { HookEditor } from './HookEditor'
import { HookTestRunner } from './HookTestRunner'
import { ThreeColumnPanel } from '../shared/ThreeColumnPanel'
import { ThreeColumnList } from '../shared/ThreeColumnList'
import { ThreeColumnDetail } from '../shared/ThreeColumnDetail'
import { ThreeColumnListFooter } from '../shared/ThreeColumnListFooter'
import { showToast } from '../../../signals/toasts'
import { HookDetail, type FlatHook, type FlatHookHandler } from './HookDetail'
import { foreignOf, withTurnedOff } from './foreign-hooks'
import { ProjectHooksReview } from './ProjectHooksReview'
import { hookKey, filterHooks, groupHooks, HookListRow } from './hooks-list-builder'

interface HookMatcher {
  matcher?: string
  hooks: FlatHookHandler[]
}
type HooksByEvent = Record<string, HookMatcher[]>

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))
}

async function customConfirm(title: string, message: string, opts?: { confirmLabel?: string; isDanger?: boolean }): Promise<boolean> {
  const show = (window as any).__showConfirmModal as ((o: { title: string; bodyHtml: string; confirmLabel?: string; isDanger?: boolean }) => Promise<boolean>) | undefined
  if (typeof show === 'function') {
    const result = await show({ title, bodyHtml: `<p>${escapeHtml(message)}</p>`, confirmLabel: opts?.confirmLabel ?? 'Delete', isDanger: opts?.isDanger ?? true })
    return !!result
  }
  return false
}

export function ActiveHooks(): JSX.Element {
  const tab = tabs.value.find(row => row.id === activeTabId.value)
  const sessionId = tab?.status === 'connected' ? tab.sessionId : undefined
  return <SessionHooks key={sessionId ?? ''} sessionId={sessionId} folder={tab?.cwd} />
}

function SessionHooks({ sessionId, folder }: { sessionId?: string; folder?: string }): JSX.Element {
  const generation = useRef(0)
  const bridge = useBridge()
  const [flatHooks, setFlatHooks] = useState<FlatHook[]>([])
  const [userHooks, setUserHooks] = useState<HooksByEvent>({})
  const [others, setOthers] = useState<ForeignHook[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [editor, setEditor] = useState<{ event: string; matcher?: string; handler: any; index?: { matcherIdx: number; handlerIdx: number } } | null>(null)
  const [showTest, setShowTest] = useState(false)
  const [filter, setFilter] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  // `showSpinner=false` on the cache-first revalidation path so we don't flip
  // the "Loading…" row back on over already-painted cached data.
  async function refresh(showSpinner = true): Promise<void> {
    const request = ++generation.current
    if (showSpinner) setLoading(true)
    setLoadError(false)
    try {
      const [settingsList, active] = await Promise.all([
        bridge.hooksList(),
        sessionId ? bridge.hooksActive(sessionId) : { hooks: [] },
      ])
      if (request !== generation.current) return
      if (!Array.isArray(active?.hooks)) throw new Error("Missing active hooks")
      const flat = (active?.hooks ?? []) as unknown as FlatHook[]
      const user = (settingsList?.hooks ?? {}) as unknown as HooksByEvent
      setFlatHooks(flat)
      const foreign = settingsList?.others ?? []
      setUserHooks(user)
      setOthers(foreign)
      if (sessionId) writePanelCache('hooks.active.v2', { sessionId, flat, user, others: foreign })
    } catch {
      // Surface the failure so a broken load reads as "couldn't load" (PanelError
      // + Retry) instead of silently falling through to the "No hooks" empty state.
      if (request === generation.current) setLoadError(true)
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }
  useEffect(() => {
    // Cache-first: paint the last-known hooks instantly (clears the spinner),
    // then revalidate in the background WITHOUT re-showing the spinner.
    const cached = readPanelCache<{ sessionId: string; flat: FlatHook[]; user: HooksByEvent; others?: ForeignHook[] }>('hooks.active.v2')
    const canUseCache = cached && sessionId && cached.sessionId === sessionId
    if (canUseCache) {
      setFlatHooks(cached.flat)
      setUserHooks(cached.user)
      setOthers(cached.others ?? [])
      setLoading(false)
    }
    void refresh(!canUseCache)
    return () => { generation.current++ }
  }, [sessionId])

  function findUserIndex(h: FlatHook): { matcherIdx: number; handlerIdx: number } | null {
    if (h.source.kind !== 'user') return null
    const matchers = userHooks[h.event] ?? []
    for (let mi = 0; mi < matchers.length; mi++) {
      const m = matchers[mi]!
      for (let hi = 0; hi < m.hooks.length; hi++) {
        if (m.hooks[hi] === h.handler || (m.matcher === h.matcher && JSON.stringify(m.hooks[hi]) === JSON.stringify(h.handler))) {
          return { matcherIdx: mi, handlerIdx: hi }
        }
      }
    }
    return null
  }

  /** Runs a change of the person's hooks and shows why it failed. */
  async function change(title: string, run: () => Promise<{ ok: boolean; error?: string }>): Promise<void> {
    try {
      const result = await run()
      if (!result.ok) throw new Error(result.error ?? 'Hook not found')
      setSelectedKey(current => current === selectedKey ? null : current)
    } catch (error) {
      showToast({ type: 'error', title, message: error instanceof Error ? error.message : String(error), duration: 5000 })
    }
    void refresh()
  }

  const allHooks = withTurnedOff(flatHooks, others)
  const filtered = filterHooks(allHooks, filter)
  const selected = filtered.find((fh, idx) => hookKey(fh, idx) === selectedKey) ?? null
  const sortedGroups = groupHooks(filtered)
  const foreign = selected ? foreignOf(selected, others) : undefined

  return (
    <ThreeColumnPanel>
      <ThreeColumnList
        title="Active hooks"
        searchValue={filter}
        onSearchChange={setFilter}
        searchPlaceholder="Search hooks, plugins or scripts…"
        footer={
          <ThreeColumnListFooter
            label="New hook"
            onClick={() => setEditor({ event: 'PostToolUse', handler: { type: 'command', command: '', shell: 'bash', host: 'auto', timeout: 30 } })}
          />
        }
      >
        {folder && <ProjectHooksReview folder={folder} />}
        {loading && <div style="padding:var(--space-3);color:var(--text-muted);font-size:var(--fs-sm)">Loading…</div>}
        {!loading && loadError && (
          <PanelError message="Could not load hooks." onRetry={() => { setLoading(true); void refresh() }} />
        )}
        {!loading && !loadError && filtered.length === 0 && (
          <EmptyState
            title={!sessionId ? 'No connected chat.' : allHooks.length === 0 ? 'No active hooks.' : 'No hooks match the filter.'}
          />
        )}
        {sortedGroups.map(([gkey, g]) => (
          <div key={gkey}>
            <div style="font-size:var(--fs-xs);text-transform:uppercase;letter-spacing:0.5px;color:var(--text-disabled);padding:12px 16px 4px">
              {g.title}
            </div>
            {g.items.map(({ fh, idx }) => {
              const key = hookKey(fh, idx)
              return (
                <HookListRow
                  key={key}
                  fh={fh}
                  selected={key === selectedKey}
                  onSelect={() => { setSelectedKey(key); setShowTest(false) }}
                />
              )
            })}
          </div>
        ))}
      </ThreeColumnList>

      <ThreeColumnDetail>
        {selected ? (
          <>
            <HookDetail
              fh={selected}
              editable={!!findUserIndex(selected)}
              foreign={foreign && {
                enabled: foreign.enabled,
                onToggle: () => void change('Hook was not changed', () => bridge.hooksSetEnabled(foreign.id, !foreign.enabled)),
                onCopy: () => void change('Hook was not copied', () => bridge.hooksCopy(foreign.id)),
              }}
              showTest={showTest}
              onToggleTest={() => setShowTest(s => !s)}
              onEdit={() => {
                const idx = findUserIndex(selected)
                if (idx) setEditor({ event: selected.event, matcher: selected.matcher, handler: selected.handler, index: idx })
              }}
              onDelete={async () => {
                const idx = findUserIndex(selected)
                if (!idx) return
                const ok = await customConfirm(
                  'Delete hook?',
                  `Delete this ${selected.event} hook from your user settings? This cannot be undone.`,
                  { confirmLabel: 'Delete', isDanger: true },
                )
                if (!ok) return
                await change('Delete failed', () => bridge.hooksDelete(selected.event, idx.matcherIdx, idx.handlerIdx))
              }}
            />
            {showTest && (
              <div style="margin-top:var(--space-3);padding-top:var(--space-3);border-top:1px solid var(--bg-surface)">
                <HookTestRunner
                  event={selected.event}
                  matcher={selected.matcher}
                  handler={selected.handler}
                />
              </div>
            )}
          </>
        ) : (
          <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;color:var(--text-muted);text-align:center;padding:var(--space-5)">
            <i class="fas fa-link" style="font-size:32px;opacity:0.3;margin-bottom:var(--space-3)" />
            <div style="font-size:var(--fs-md);margin-bottom:var(--space-2);color:var(--text-secondary)">Select a hook to inspect</div>
            <div style="font-size:var(--fs-sm);max-width:380px;line-height:var(--lh-base)">
              Choose a hook to see when and where it runs. Open Log for recent executions.
            </div>
          </div>
        )}
      </ThreeColumnDetail>

      {editor && (
        <HookEditor
          initial={editor}
          onSave={() => { setEditor(null); refresh() }}
          onCancel={() => setEditor(null)}
        />
      )}
    </ThreeColumnPanel>
  )
}
