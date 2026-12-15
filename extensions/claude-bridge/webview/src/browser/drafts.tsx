// Хостовые черновики подключаются только к браузерной оболочке общего composer.
import { signal } from '@preact/signals'
import { inv, sub } from '../lib/bridge-transport'
import { vscodeApi } from '../lib/webview-api'
import { installInputDraftPort } from '../lib/input-draft-port'
import { WorkspaceDraftClient } from '../lib/workspace-draft-client'
import type { WorkspaceDraftWireReply, WorkspaceDraftWireState, WorkspaceDraftState } from '@kamin/bridge-contracts/workspace-draft'
import { withReturned } from '@kamin/bridge-submissions'
import { activeTabId } from '../signals/tabs'
import { clearLegacyDraft, readLegacyDraft } from '../lib/legacy-drafts'

const revision = signal(0)
/** What a tab's draft could not keep (a returned or earlier draft's
 *  attachment that failed the draft check), until dismissed. */
const notices = signal<ReadonlyMap<string, string>>(new Map())
function setNotice(id: string, text: string | undefined): void {
  const next = new Map(notices.peek())
  if (text) next.set(id, text)
  else next.delete(id)
  notices.value = next
}
/** A draft kept in this document before the host kept drafts joins the host's
 *  draft once (in front of what it holds), then leaves the document. */
const migrated = new Set<string>()
function migrateLegacy(id: string): void {
  if (migrated.has(id)) return
  migrated.add(id)
  const legacy = readLegacyDraft(id)
  if (!legacy) return
  if (legacy.notice) setNotice(id, legacy.notice)
  const { draft } = legacy
  if (!draft.text && !draft.attachments.length) { clearLegacyDraft(id); return }
  void client.edit(id, value => withReturned(value, draft).draft).then(() => clearLegacyDraft(id),
    error => console.warn('An earlier draft stays in this document until the host takes it', error))
}
const client = new WorkspaceDraftClient({
  get: id => inv('workspace:draft:get', id) as Promise<WorkspaceDraftState>,
  update: (id, base, value) => inv('workspace:draft:update', id, base, value) as Promise<WorkspaceDraftWireReply>,
}, () => { revision.value++ })

export function connectDrafts(): void {
  installInputDraftPort({ watch: (id, apply) => {
    const unwatch = client.watch(id, apply)
    migrateLegacy(id)
    return unwatch
  }, save: (id, value) => client.save(id, value),
    edit: (id, change) => { void client.edit(id, change) },
    restore: (id, value) => client.restore(id, value),
    ready(id) { revision.value; return ['saved', 'saving'].includes(client.status(id)) } })
  sub('workspace:draft:state', (id, state) => client.observe(id as string, state as WorkspaceDraftWireState))
  sub('workspace:draft:notice', (id, text) => { if (typeof id === 'string' && typeof text === 'string') setNotice(id, text) })
  sub('bridge:reconnected', () => client.refresh())
  sub('tab:list-changed', list => {
    const ids = (list as { id: string }[]).map(tab => tab.id)
    const keep = client.retain(ids)
    for (const id of migrated) if (!keep.has(id)) migrated.delete(id)
    const current = notices.peek()
    if (!current.size) return
    const retained = new Map([...current].filter(([id]) => keep.has(id)))
    if (retained.size !== current.size) notices.value = retained
  })
  vscodeApi.onDisconnect?.(() => client.disconnected())
}

/** `problemsOnly`: the KaminIDE panel shows only a conflict or a failed save. */
export function DraftNotice({ problemsOnly = false }: { problemsOnly?: boolean } = {}) {
  revision.value
  const id = activeTabId.value
  if (!id) return null
  const notice = notices.value.get(id)
  if (notice) return <div role="alert" data-workspace-draft="notice" class="ws-draft-status"><span>{notice}</span>
    <button type="button" onClick={() => setNotice(id, undefined)}>Dismiss</button></div>
  const status = client.status(id)
  if (problemsOnly && status !== 'conflict' && status !== 'unsaved') return null
  const text = { loading: 'Loading draft…', saved: 'Draft saved', saving: 'Saving draft…',
    conflict: 'Draft changed in another page. Your local text is still here.',
    unsaved: 'Draft could not be saved. Keep this page open.' }[status]
  return <div role="status" data-workspace-draft={status} class="ws-draft-status">
    <span>{status === 'unsaved' && <i class="fas fa-triangle-exclamation" aria-hidden="true" />}{text}</span>
    {status === 'conflict' && <><button type="button" onClick={() => client.resolve(id, false)}>Use workspace draft</button>
      <button type="button" onClick={() => client.resolve(id, true)}>Keep this draft</button></>}
    {status === 'unsaved' && <button type="button" onClick={() => client.refresh(id)}>Check saved draft</button>}
  </div>
}
