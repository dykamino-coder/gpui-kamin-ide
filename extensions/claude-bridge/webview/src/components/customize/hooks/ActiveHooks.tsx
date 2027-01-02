// Active hooks tab — 3-column list/detail of currently-installed hooks.
// Owns: data fetch, filter, selection, editor modal. Detail card and
// list-row rendering are in sibling modules to keep this thin.

import { Strip } from '../../ui/Strip'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeTabId, tabs } from '../../../signals/tabs'
import { useBridge } from '../../../hooks/useBridge'
import { readPanelCache, writePanelCache } from '../../../lib/panel-cache'
import { EmptyState } from '../../ui/EmptyState'
import { PanelError } from '../../ui/PanelError'
import { HookEditor } from './HookEditor'
import type { EditedHook } from './hook-fields'
import { HookTestRunner } from './HookTestRunner'
import { ThreeColumnPanel } from '../shared/ThreeColumnPanel'
import { ThreeColumnList } from '../shared/ThreeColumnList'
import { ThreeColumnDetail } from '../shared/ThreeColumnDetail'
import { ThreeColumnListFooter } from '../shared/ThreeColumnListFooter'
import { showToast } from '../../../signals/toasts'
import { askToConfirm } from '../../../signals/confirm'
import { HookDetail } from './HookDetail'
import type { FlatHook } from './HookDetail'
import { ProjectHooksReview } from './ProjectHooksReview'
import { hookKey, filterHooks, groupHooks, HookListRow } from './hooks-list-builder'
import { errorText, ownErrors } from '../../../lib/own-errors'

interface HookHandler {
  type: string
  command?: string
  prompt?: string
  url?: string
  host?: string
  if?: string
  timeout?: number
  shell?: string
}
interface HookMatcher {
  matcher?: string
  hooks: HookHandler[]
}
type HooksByEvent = Record<string, HookMatcher[]>

export function ActiveHooks(): JSX.Element {
  const tab = tabs.value.find(row => row.id === activeTabId.value)
  const sessionId = tab?.status === 'connected' && !tab.dormant ? tab.sessionId : undefined
  return <SessionHooks key={JSON.stringify([sessionId, tab?.cwd])} sessionId={sessionId} folder={tab?.cwd} />
}

function SessionHooks({ sessionId, folder }: { sessionId?: string; folder?: string }): JSX.Element {
  const generation = useRef(0)
  const bridge = useBridge()
  const [flatHooks, setFlatHooks] = useState<FlatHook[]>([])
  const [userHooks, setUserHooks] = useState<HooksByEvent>({})
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [configured, setConfigured] = useState(!sessionId)
  const [editor, setEditor] = useState<EditedHook | null>(null)
  const opening = useRef(0)
  function edit(hook: EditedHook) {
    opening.current++
    setEditor(hook)
  }
  const [showTest, setShowTest] = useState(false)
  const [filter, setFilter] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)

  // `showSpinner=false` on the cache-first revalidation path so we don't flip
  // the "Loading…" row back on over already-painted cached data.
  async function refresh(showSpinner = true): Promise<void> {
    const request = ++generation.current
    if (showSpinner) setLoading(true)
    setLoadError(null)
    try {
      const api = ownErrors(bridge)
      // A restored chat can keep its old session id after the server has
      // retired it. Its settings are still here, even without a live registry.
      const live = sessionId ? api.hooksActive(sessionId).catch(() => null) : null
      const [settingsList, active] = await Promise.all([api.hooksList(), live])
      if (request !== generation.current) return
      const local = !Array.isArray(active?.hooks)
      const rows = local ? await api.hooksListAll(folder) : active
      if (request !== generation.current) return
      if (!Array.isArray(rows?.hooks)) throw new Error('Could not read your hook settings.')
      const flat = rows.hooks as unknown as FlatHook[]
      const user = (settingsList?.hooks ?? {}) as unknown as HooksByEvent
      setConfigured(local)
      setFlatHooks(flat)
      setUserHooks(user)
      if (sessionId && !local) writePanelCache('hooks.active.v2', { sessionId, flat, user })
    } catch (error) {
      // Surface the failure so a broken load reads as "couldn't load" (PanelError
      // + Retry) instead of silently falling through to the "No hooks" empty state.
      if (request === generation.current) setLoadError(errorText(error))
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }
  useEffect(() => {
    // Cache-first: paint the last-known hooks instantly (clears the spinner),
    // then revalidate in the background WITHOUT re-showing the spinner.
    const cached = readPanelCache<{ sessionId: string; flat: FlatHook[]; user: HooksByEvent }>('hooks.active.v2')
    const canUseCache = cached && sessionId && cached.sessionId === sessionId
    if (canUseCache) {
      setFlatHooks(cached.flat)
      setUserHooks(cached.user)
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

  const filtered = filterHooks(flatHooks, filter)
  const selected = filtered.find((fh, idx) => hookKey(fh, idx) === selectedKey) ?? null
  const sortedGroups = groupHooks(filtered)

  return (
    <ThreeColumnPanel>
      <ThreeColumnList
        title={configured ? 'Configured hooks' : 'Active hooks'}
        searchValue={filter}
        onSearchChange={setFilter}
        searchPlaceholder="Search hooks, plugins or scripts…"
        footer={
          <ThreeColumnListFooter
            label="New hook"
            onClick={() => edit({ event: 'PostToolUse', handler: { type: 'command', command: '', shell: 'bash', host: 'auto', timeout: 30 } })}
          />
        }
      >
        {folder && <ProjectHooksReview folder={folder} />}
        {!loading && !loadError && configured && (
          <div role="status" style="padding:var(--space-3);color:var(--text-secondary);font-size:var(--fs-sm)">
            {sessionId ? <>Showing saved settings. We couldn’t check which hooks are active in this chat.{' '}
              <Button size="compact" onClick={() => void refresh()}>Retry</Button></>
              : 'No connected chat. Showing saved settings. Connect a chat to see which hooks are active.'}
          </div>
        )}
        {loading && <div style="padding:var(--space-3);color:var(--text-muted);font-size:var(--fs-sm)">Loading…</div>}
        {!loading && loadError && (
          <PanelError message={loadError} kept={flatHooks.length > 0} onRetry={() => { setLoading(true); void refresh() }} />
        )}
        {!loading && !loadError && filtered.length === 0 && (
          <EmptyState
            title={flatHooks.length ? 'No hooks match the filter.' : configured ? 'No hooks configured.' : 'No active hooks.'}
          />
        )}
        <div data-vertical="" style="position:relative;isolation:isolate">
          <Strip items=".hook-row" />
          {sortedGroups.map(([gkey, g]) => (
            <div key={gkey}>
              <div style="font-size:var(--fs-xs);letter-spacing:0.5px;color:var(--text-disabled);padding:12px 16px 4px">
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
        </div>
      </ThreeColumnList>

      <ThreeColumnDetail>
        {selected ? (
          <>
            <HookDetail
              fh={selected}
              editable={!!findUserIndex(selected)}
              showTest={showTest}
              onToggleTest={() => setShowTest(s => !s)}
              onEdit={() => {
                const idx = findUserIndex(selected)
                if (idx) edit({ event: selected.event, matcher: selected.matcher, handler: selected.handler, index: idx })
              }}
              onDelete={async () => {
                const idx = findUserIndex(selected)
                if (!idx) return
                const ok = await askToConfirm({ title: 'Delete hook?', text: `Delete this ${selected.event} hook from your user settings? This cannot be undone.` })
                if (!ok) return
                try {
                  const result = await ownErrors(bridge).hooksDelete(selected.event, idx.matcherIdx, idx.handlerIdx)
                  if (!result.ok) throw new Error(result.error ?? 'Hook not found')
                  setSelectedKey(current => current === selectedKey ? null : current)
                } catch (error) {
                  showToast({ type: 'error', title: 'Delete failed', message: errorText(error), duration: 5000 })
                }
                refresh()
              }}
            />
            {showTest && (
              <div style="margin-top:var(--space-3);padding-top:var(--space-3);border-top:1px solid var(--line)">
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
        <HookEditor key={opening.current}
          initial={editor}
          onSave={() => { setEditor(current => current === editor ? null : current); void refresh(false) }}
          onCancel={() => setEditor(null)}
        />
      )}
    </ThreeColumnPanel>
  )
}
