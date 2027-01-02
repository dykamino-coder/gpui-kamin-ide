import { Modal } from '../../components/ui/Modal'
import { Button } from '../../components/ui/Button'
import { Strip } from '../../components/ui/Strip'
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { SavedSession } from '@kamin/bridge-contracts/types'
import { useSavedSessions } from '../../hooks/useSavedSessions'
import { EngineIcon } from '../../components/common/EngineIcon'
import { activeTabId, tabs, pinnedTabs } from '../../signals/tabs'
import { togglePinTab } from '../../lib/tabs-persist'
import { shellState, updateShell } from './state'
import { sessionNames } from '../../signals/session-names'
import { ChatMark } from './ChatMark'
import { activateSession, newSession, renameSession, resumeSession } from './session-actions'
import { letterForChat } from './panel-keys'

function SessionAge({ createdAt }: { createdAt: string }) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(createdAt)) / 60000))
  const label = !Number.isFinite(minutes) ? '' : minutes < 1 ? 'now' : minutes < 60 ? `${minutes}m` : minutes < 1440 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`
  return <span class="session-time" title={createdAt}>{label}</span>
}

/** Chats added to a project's list by one press. */
const PAST_CHATS = 20

/** The newest chats of a project; the others are a press away. */
function PastChats({ chats, row }: { chats: SavedSession[]; row: (chat: SavedSession) => ComponentChildren }) {
  const [shown, setShown] = useState(PAST_CHATS)
  const left = chats.length - shown
  return <>
    {chats.slice(0, shown).map(row)}
    {left > 0 && <Button size="bare" class="ws-more" onClick={() => setShown(shown + PAST_CHATS)}>
      Show {Math.min(left, PAST_CHATS)} more <small>{left} left</small>
    </Button>}
  </>
}

export function SessionSidebar({ onOpen }: { onOpen?: () => void }) {
  const { savedSessions, removeSaved } = useSavedSessions()
  const [pendingDelete, setPendingDelete] = useState<SavedSession | null>(null)
  const cancelBtnRef = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const afterDelete = useRef<HTMLElement[]>([])
  const closeDeleteDialog = () => setPendingDelete(null)
  function confirmDelete() {
    if (!pendingDelete || afterDelete.current.length) return
    // Соседние строки сохраняют DOM-узлы по ключу разговора даже при смене порядка.
    const row = opener.current?.closest('.ws-session-row')
    const rows = Array.from(row?.closest('.ws-projects')?.querySelectorAll<HTMLElement>('.ws-session-open') ?? [])
    const at = rows.findIndex(button => row?.contains(button))
    afterDelete.current = [rows[at + 1], rows[at - 1], heading.current].filter((el): el is HTMLElement => !!el)
    closeDeleteDialog()
    removeSaved(pendingDelete.conversationId)
  }
  useLayoutEffect(() => {
    if (pendingDelete) return
    afterDelete.current.find(el => el.isConnected)?.focus()
    afterDelete.current = []
    opener.current?.removeAttribute('data-delete-opener')
    opener.current = null
  }, [pendingDelete])
  const open = (id: string) => { activateSession(id); onOpen?.() }
  const live = tabs.value
  const opened = new Set(live.map(t => t.conversationId).filter(Boolean))
  const saved = savedSessions.filter(s => !opened.has(s.conversationId))
  const projects = [...new Set([...live.map(t => t.cwd || ''), ...saved.map(s => s.cwd || '')])]
    .sort((a, b) => !a ? -1 : !b ? 1 : Number(live.some(t => t.cwd === b)) - Number(live.some(t => t.cwd === a)) || a.localeCompare(b))
  return <aside class="ws-sidebar" aria-label="Sessions and projects">
    <div class="ws-session-actions">
      <Strip items=".ws-session-actions > button" />
      <Button size="bare" onClick={() => void newSession(true)}><i class="fas fa-folder-plus" />New session (folder…)</Button>
      <Button size="bare" onClick={() => void newSession(false)}><i class="fas fa-plus" />No folder session</Button>
    </div>
    <div class="ws-section-label" ref={heading} tabIndex={-1}>Projects</div>
    <div class="ws-projects">
      <Strip items=".ws-session-row,.ws-project-header" />
      {!projects.length && <p class="ws-empty">No projects yet. Open a folder or start a session.</p>}
      {projects.map(cwd => {
        const sessions = live.filter(t => (t.cwd || '') === cwd)
        const history = saved.filter(s => (s.cwd || '') === cwd).sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
        const expanded = shellState.value.expandedProjects.includes(cwd)
        return <section key={cwd} class="ws-project">
          <Button size="bare" class="ws-project-header" title={cwd || 'No folder'} aria-expanded={expanded}
            onClick={() => updateShell({ type: 'project', cwd, expanded: !expanded })}>
            <i class={'fas ' + (expanded ? 'fa-chevron-down' : 'fa-chevron-right')} />
            <i class="far fa-folder" /><span>{cwd.split(/[\\/]/).filter(Boolean).pop() || 'No folder'}</span>
            <small>{sessions.length + history.length}</small>
          </Button>
          {sessions.map(tab => <div class={'ws-session-row' + (activeTabId.value === tab.id ? ' selected' : '')} key={tab.id}>
            <Button size="bare" class="ws-session-open" onClick={() => open(tab.id)} onKeyDown={e => letterForChat(e, tab.id, () => open(tab.id))} onDblClick={() => renameSession(tab.id)} title={tab.sessionTitle || tab.label}>
              <ChatMark chat={tab} sidebar />
              <span>{sessionNames.value.get(tab.id)}</span><SessionAge createdAt={tab.createdAt} />
            </Button>
            <Button size="bare" class={'ws-row-pin' + (pinnedTabs.value.has(tab.id) ? ' pinned' : '')} aria-label={pinnedTabs.value.has(tab.id) ? 'Unpin session' : 'Pin session'}
              onClick={() => togglePinTab(tab.id)}><i class="fas fa-thumbtack" /></Button>
          </div>)}
          {expanded && <PastChats chats={history} row={session => <div class="ws-session-row ws-saved" key={session.conversationId}>
            <Button size="bare" class="ws-session-open" title={session.label}
              onClick={() => { void resumeSession(session.conversationId, cwd); onOpen?.() }}>
              <EngineIcon engine={session.engine} muted /><span>{session.label || new Date(session.lastActivity).toLocaleDateString('en-CA')}</span>
              <SessionAge createdAt={session.lastActivity} />
            </Button>
            <Button size="bare" class="ws-row-delete" aria-label={`Delete saved conversation ${session.label || session.conversationId}`}
              title="Delete saved conversation" onClick={(e) => {
                opener.current = e.currentTarget
                e.currentTarget.setAttribute('data-delete-opener', '')
                e.currentTarget.focus({ preventScroll: true })
                setPendingDelete(session)
              }}>
              <i class="fas fa-trash" />
            </Button>
          </div>} />}
        </section>
      })}
    </div>
    {pendingDelete && (
      <Modal title="Delete saved conversation" size="sm" showClose={false}
        initialFocus={cancelBtnRef} onClose={closeDeleteDialog} footer={<>
          <Button buttonRef={cancelBtnRef} onClick={closeDeleteDialog}>Cancel</Button>
          <Button variant="danger" onClick={confirmDelete}>Delete</Button>
        </>}>
        Delete saved conversation <strong>{pendingDelete.label || pendingDelete.conversationId}</strong>? This removes its history on the server and cannot be undone.
      </Modal>
    )}
  </aside>
}
