//! Проекты и диалог удаления. Изменения открытого чата читает сама строка.
import { Modal } from '../../components/ui/Modal'
import { Button } from '../../components/ui/Button'
import { Strip } from '../../components/ui/Strip'
import { memo } from 'preact/compat'
import { useComputed } from '@preact/signals'
import { ProjectList, type Selection } from './ProjectList'
import { SessionAge } from './SessionAge'
import { createProjectIndex, sameSaved, sidebarExpanded, sidebarMembership, sidebarRows, type SidebarProject } from './sidebar-projects'
import { useCallback, useMemo, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { SavedSession } from '@kamin/bridge-contracts/types'
import { useSavedSessions } from '../../hooks/useSavedSessions'
import { EngineIcon } from '../../components/common/EngineIcon'
import { activeTabId, pinnedTabs } from '../../signals/tabs'
import { togglePinTab } from '../../lib/tabs-persist'
import { updateShell } from './state'
import { sessionNames } from '../../signals/session-names'
import { ChatMark } from './ChatMark'
import { activateSession, newSession, renameSession, resumeSession } from './session-actions'
import { letterForChat } from './panel-keys'

type Actions = {
  onOpen: () => void
  onDelete: (session: SavedSession, button: HTMLButtonElement) => void
}

const LiveRow = memo(function LiveRow({ id, onOpen, selection }: Selection & { id: string; onOpen: () => void }) {
  const tab = useComputed(() => sidebarRows.value.get(id)).value
  const selected = useComputed(() => activeTabId.value === id).value
  const pinned = useComputed(() => pinnedTabs.value.has(id)).value
  const name = useComputed(() => sessionNames.value.get(id)).value
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!selected || !row.current) return
    // Две строки могут обновиться в любом порядке при смене выбора.
    const element = row.current
    selection.current = element
    return () => { if (selection.current === element) selection.current = null }
  }, [selected, selection])
  if (!tab) return null
  const open = () => { activateSession(id); onOpen() }
  return <div ref={row} class={'ws-session-row' + (selected ? ' selected' : '')} data-conversation={tab.conversationId}>
    <Button size="bare" class="ws-session-open" onClick={open} onKeyDown={e => letterForChat(e, id, open)}
      onDblClick={() => renameSession(id)} title={tab.sessionTitle || tab.label}>
      <ChatMark chat={tab} sidebar />
      <span>{name}</span><SessionAge createdAt={tab.createdAt} />
    </Button>
    <Button size="bare" class={'ws-row-pin' + (pinned ? ' pinned' : '')} aria-label={pinned ? 'Unpin session' : 'Pin session'}
      onClick={() => togglePinTab(id)}><i class="fas fa-thumbtack" /></Button>
  </div>
})

const SavedRow = memo(function SavedRow({ session, onOpen, onDelete }: Actions & { session: SavedSession }) {
  return <div class="ws-session-row ws-saved" data-conversation={session.conversationId}>
    <Button size="bare" class="ws-session-open" title={session.label}
      onClick={() => { void resumeSession(session.conversationId, session.cwd || ''); onOpen() }}>
      <EngineIcon engine={session.engine} muted /><span>{session.label || new Date(session.lastActivity).toLocaleDateString('en-CA')}</span>
      <SessionAge createdAt={session.lastActivity} />
    </Button>
    <Button size="bare" class="ws-row-delete" aria-label={`Delete saved conversation ${session.label || session.conversationId}`}
      title="Delete saved conversation" onClick={e => onDelete(session, e.currentTarget)}>
      <i class="fas fa-trash" />
    </Button>
  </div>
}, (a, b) => a.onOpen === b.onOpen && a.onDelete === b.onDelete && sameSaved(a.session, b.session))

const PAST_CHATS = 20

function PastChats({ history, hidden, ...actions }: Pick<SidebarProject, 'history' | 'hidden'> & Actions) {
  const [shown, setShown] = useState(PAST_CHATS)
  const chats = useMemo(() => {
    const excluded = new Set(hidden)
    return history.filter(chat => !excluded.has(chat.conversationId))
      .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity))
  }, [history, hidden])
  const left = chats.length - shown
  return <>
    {chats.slice(0, shown).map(session => <SavedRow key={session.conversationId} session={session} {...actions} />)}
    {left > 0 && <Button size="bare" class="ws-more" onClick={() => setShown(shown + PAST_CHATS)}>
      Show {Math.min(left, PAST_CHATS)} more <small>{left} left</small>
    </Button>}
  </>
}

type SectionProps = SidebarProject & Actions & Selection & { expanded: boolean }
const ProjectSection = memo(function ProjectSection({ cwd, ids, history, hidden, expanded, selection, ...actions }: SectionProps) {
  return <section class="ws-project">
    <Button size="bare" class="ws-project-header" title={cwd || 'No folder'} aria-expanded={expanded}
      onClick={() => updateShell({ type: 'project', cwd, expanded: !expanded })}>
      <i class={'fas ' + (expanded ? 'fa-chevron-down' : 'fa-chevron-right')} />
      <i class="far fa-folder" /><span>{cwd.split(/[\\/]/).filter(Boolean).pop() || 'No folder'}</span>
      <small>{ids.length + history.length - hidden.length}</small>
    </Button>
    {ids.map(id => <LiveRow key={id} id={id} selection={selection} onOpen={actions.onOpen} />)}
    {expanded && <PastChats history={history} hidden={hidden} {...actions} />}
  </section>
})

const Projects = memo(function Projects({ projects, ...actions }: Actions & { projects: SidebarProject[] }) {
  const selection = useRef<HTMLDivElement>(null)
  const expanded = sidebarExpanded.value
  return <ProjectList selection={selection}>
    {!projects.length && <p class="ws-empty">No projects yet. Open a folder or start a session.</p>}
    {projects.map(project => <ProjectSection key={project.cwd} {...project} selection={selection} expanded={expanded.has(project.cwd)} {...actions} />)}
  </ProjectList>
})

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
  const callback = useRef(onOpen)
  callback.current = onOpen
  const opened = useCallback(() => callback.current?.(), [])
  const askDelete = useCallback((session: SavedSession, button: HTMLButtonElement) => {
    opener.current = button
    button.setAttribute('data-delete-opener', '')
    button.focus({ preventScroll: true })
    setPendingDelete(session)
  }, [])
  const index = useMemo(createProjectIndex, [])
  const live = sidebarMembership.value
  const projects = useMemo(() => index(live, savedSessions), [index, live, savedSessions])
  return <aside class="ws-sidebar" aria-label="Sessions and projects">
    <div class="ws-session-actions">
      <Strip items=".ws-session-actions > button" />
      <Button size="bare" onClick={() => void newSession(true)}><i class="fas fa-folder-plus" />New session (folder…)</Button>
      <Button size="bare" onClick={() => void newSession(false)}><i class="fas fa-plus" />No folder session</Button>
    </div>
    <div class="ws-section-label" ref={heading} tabIndex={-1}>Projects</div>
    <Projects projects={projects} onOpen={opened} onDelete={askDelete} />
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
