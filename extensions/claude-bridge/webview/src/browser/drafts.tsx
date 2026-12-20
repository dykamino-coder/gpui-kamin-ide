// Хостовые черновики подключаются только к браузерной оболочке общего composer.
import { signal } from '@preact/signals'
import { inv, sub } from '../lib/bridge-transport'
import { INVOKE } from '@kamin/bridge-contracts/page-channels'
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
  get: id => inv(INVOKE.getWorkspaceDraft, id) as Promise<WorkspaceDraftState>,
  update: (id, base, value) => inv(INVOKE.updateWorkspaceDraft, id, base, value) as Promise<WorkspaceDraftWireReply>,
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

const PREVIEW_CHARS = 80

/** A refused message came back while this page held text typed after it. It is
 *  offered back; neither choice touches the typed text. */
function ReturnedNotice({ id, message, files }: { id: string; message: string; files: number }) {
  const line = message.replace(/\s+/g, ' ').trim()
  const preview = line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1)}…` : line
  const attached = files ? ` (${files} attached file${files === 1 ? '' : 's'})` : ''
  return <div role="alert" data-workspace-draft="returned" class="ws-draft-status">
    <span><i class="fas fa-rotate-left" aria-hidden="true" />
      <span>Your message was not sent{preview ? <>: <q>{preview}</q></> : ''}{attached}. What you typed after it stays in the input.</span></span>
    <button type="button" onClick={() => client.settleReturned(id, true)}>Put it back in front</button>
    <button type="button" onClick={() => client.settleReturned(id, false)}>Discard it</button>
  </div>
}

/** `problemsOnly`: the KaminIDE panel shows only what needs the person: a
 *  returned message, a conflict or a failed save. */
export function DraftNotice({ problemsOnly = false }: { problemsOnly?: boolean } = {}) {
  revision.value
  const id = activeTabId.value
  if (!id) return null
  const notice = notices.value.get(id)
  if (notice) return <div role="alert" data-workspace-draft="notice" class="ws-draft-status"><span>{notice}</span>
    <button type="button" onClick={() => setNotice(id, undefined)}>Dismiss</button></div>
  const status = client.status(id)
  const returned = status === 'returned' ? client.returnedMessage(id) : undefined
  if (returned) return <ReturnedNotice id={id} message={returned.text} files={returned.attachments.length} />
  if (problemsOnly && status !== 'conflict' && status !== 'unsaved') return null
  const text = { loading: 'Loading draft…', saved: 'Draft saved', saving: 'Saving draft…',
    conflict: 'Draft changed in another page. Your local text is still here.',
    unsaved: 'Draft could not be saved. Keep this page open.', returned: 'Saving draft…' }[status]
  return <div role="status" data-workspace-draft={status} class="ws-draft-status">
    <span>{status === 'unsaved' && <i class="fas fa-triangle-exclamation" aria-hidden="true" />}{text}</span>
    {status === 'conflict' && <><button type="button" onClick={() => client.resolve(id, false)}>Use workspace draft</button>
      <button type="button" onClick={() => client.resolve(id, true)}>Keep this draft</button></>}
    {status === 'unsaved' && <button type="button" onClick={() => client.refresh(id)}>Check saved draft</button>}
  </div>
}
