// The native and browser pages bind the same SDK to their host transport.
import type { ComponentChildren } from 'preact'
import { Button } from '../components/ui/Button'
import { computed, signal } from '@preact/signals'
import { invShown, sub } from '../lib/bridge-transport'
import { vscodeApi } from '../lib/webview-api'
import { installInputDraftPort } from '../lib/input-draft-port'
import { modelsOf, connectWorkspaceDrafts, type WorkspaceDraftClient } from '@kamin/bridge-client/composer'
import { isAgentEngine } from '@kamin/bridge-contracts/types'
import { entryOf } from '@kamin/bridge-client/transcript'
import { engineAuth, engineBlock, engineCatalogs } from '../signals/agent'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'
import { receiveSubmission } from '../signals/submissions'
import { withoutBridgeContext } from '../utils/bridge-context'
import { returnInto, withReturned, type ReturnedBlock } from '@kamin/bridge-submissions'
import type { WorkspaceDraft, WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import { draftNotices as notices, setDraftNotice as setNotice } from '../signals/draft-notices'
import { activeTabId, tabs } from '../signals/tabs'
import { jsonlEntriesByTab } from '../signals/jsonl-store'
import { lostLink } from '../signals/lost-link'
import { errorText } from '../lib/own-errors'
import { keepEarlyIn } from '../lib/early-draft'
import { choiceWarning, draftChoices, earlyWords, leaveEarlyWords, openEarlyWords, retainChoices } from './draft-choices'
import { clearLegacyDraft, readLegacyDraft } from '../lib/legacy-drafts'

const revision = signal(0)
/** The refused message the host put into a tab's draft, while the draft still
 *  holds it: only then a notice says that it is back in the input. */
const back = signal<ReadonlyMap<string, WorkspaceDraft>>(new Map())
function setBack(id: string, message: WorkspaceDraft | undefined): void {
  if (!message && !back.peek().has(id)) return
  const next = new Map(back.peek())
  if (message) next.set(id, message)
  else next.delete(id)
  back.value = next
}
/** The draft is this now. Attachments it does not name are unchanged. */
function followBack(id: string, draft: WorkspaceDraftWireState['value']): void {
  const message = back.peek().get(id)
  if (message && !(draft.text.includes(message.text) &&
      message.attachments.every(file => draft.attachments?.some(({ path }) => path === file.path) ?? true))) setBack(id, undefined)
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
let client: WorkspaceDraftClient
/** Why the last exchange about a tab's draft failed; gone when a save succeeds. */
const unanswered = new Map<string, string>()
/** A failure is a state of the draft, shown by DraftNotice. */
function ask(channel: string, ...args: unknown[]): Promise<unknown> {
  const answer = invShown(channel, ...args)
  const id = String(args[0])
  if (channel.startsWith('workspace:draft:')) void answer.then(() => { if (channel.endsWith(':update')) unanswered.delete(id) }, error => unanswered.set(id, errorText(error)))
  return answer
}
type Selection = { engine?: string; model?: string; effort?: string }
// The model of a recovered draft may be gone. Read the chat's choice and the live catalog while
// the notice is shown: another model may be picked, and the catalog can arrive after the draft.
const recovered = new Map<string, { text: string; selection: Selection; folders: string[] }>()
function notify(id: string, text: string, selection?: Selection, folders: string[] = []) {
  if (selection) recovered.set(id, { text, selection, folders })
  else recovered.delete(id)
  setNotice(id, text)
}

/** Read by the person: the host keeps a recovered draft's notice until then. */
function dismissNotice(id: string): void {
  setNotice(id, undefined)
  if (recovered.delete(id)) void ask('workspace:draft:dismiss', id).catch(error => console.warn('The notice of a draft was not dismissed', error))
}

function selectionWarning(id: string, saved: Selection): string {
  const tab = tabs.value.find(tab => tab.id === id)
  const { engine, model } = tab?.goesTo ?? { engine: tab?.engine ?? saved.engine, model: tab?.model ?? saved.model }
  if (!engine) return ''
  if (!isAgentEngine(engine)) return 'The original engine is unavailable. Choose a model before sending. '
  const catalog = engineCatalogs.value[engine]
  const blocked = engineBlock(engine, engineAuth.value, catalog)
  if (blocked) return blocked + ' Choose another model before sending. '
  if (!model) return ''
  const choices = modelsOf(engine, catalog?.models)
  if (catalog?.error || !catalog && !entryOf(model, choices))
    return 'Could not verify the model ' + model + '. Check the model before sending. '
  if (!entryOf(model, choices)) return 'The model ' + model + ' is unavailable. Choose another before sending. '
  return ''
}

function retainDrafts(keep: ReadonlySet<string>): void {
  retainChoices(keep)
  for (const id of recovered.keys()) if (!keep.has(id)) recovered.delete(id)
  for (const id of returnedBlocks.keys()) if (!keep.has(id)) returnedBlocks.delete(id)
  for (const id of migrated) if (!keep.has(id)) migrated.delete(id)
  for (const id of unanswered.keys()) if (!keep.has(id)) unanswered.delete(id)
  for (const id of back.peek().keys()) if (!keep.has(id)) setBack(id, undefined)
  const current = notices.peek()
  if (!current.size) return
  const retained = new Map([...current].filter(([id]) => keep.has(id)))
  if (retained.size !== current.size) notices.value = retained
}

// The native page can outlive its host too. Invalidate any unanswered
// read or save before comparing the live editor with the replacement.
function hostReplaced(): void {
  client.disconnected()
  client.refresh()
}

export function connectDrafts(): void {
  if (!vscodeApi.onHostMessage) window.addEventListener('kamin-host-replaced', hostReplaced)
  keepEarlyIn(earlyWords)
  // A page leaving must not take a late first read away from its successor.
  window.addEventListener('pagehide', function end(event) {
    client.leaving()
    client.disconnected()
    if (!event.persisted) {
      leaveEarlyWords()
      window.removeEventListener('pagehide', end)
    }
  })
  // The program can still cancel a handoff. Keep its pending read live until pagehide.
  Object.assign(window, { __kaminLeaving: () => client.leaving() })
  client = connectWorkspaceDrafts({
    invoke: ask,
    on: sub,
    onDisconnect: handler => vscodeApi.onDisconnect?.(handler) ?? (() => {}),
  }, {
    choices: draftChoices,
    changed: () => { revision.value++ },
    notice: notify,
    state: (id, { returned, revision, value }) => {
      const now = returned?.filter(item => item.revision === revision).at(-1)
      if (now) setBack(id, now.value)
      else followBack(id, value)
    },
    retained: retainDrafts,
  }).client
  installInputDraftPort({ watch: (id, apply) => {
    openEarlyWords(id)
    const unwatch = client.watch(id, apply)
    migrateLegacy(id)
    return unwatch
  }, save: (id, value) => {
    if (!value.text && !value.attachments.length) setNotice(id, undefined)
    followBack(id, value)
    client.save(id, value)
  },
    edit: (id, change) => client.edit(id, change),
    restore: (id, value) => client.restore(id, value),
    ready(id) { void revision.value; return client.ready(id) } })
}

// Keep the cancellation record until the draft client has saved the edit,
// including when the page was offline. Successive returns keep queue order.
const cancelled = new Set<string>()
const returnedBlocks = new Map<string, ReturnedBlock & { order: number }>()
export async function returnSubmission([tab, text, id, original]: [string, string, string, ...unknown[]],
  orphan: boolean, cwd?: string, order = 0, selection: Selection = {}) {
  const draft = draftOf(original)?.draft ?? { text: withoutBridgeContext(text), attachments: [] }
  if (orphan) {
    // Never send a missing chat's text to the currently selected conversation. The host
    // finds the draft a folder that is there, and says what the person has to know.
    const bridge = window.kaminBridge
    const { engine, model, effort } = selection
    const target = await bridge.createTab({ ...await bridge.getConfig(), cwd: cwd ?? '', backgroundDraft: true,
      ...(isAgentEngine(engine) ? { engine, model, effort } : {}) })
    if (!target || !await client.restore(target, draft)) throw new Error('Could not restore the pending message')
    return
  }
  if (!cancelled.has(id)) {
    receiveSubmission(tab, { id, state: 'cancelled', rejected: true, kept: null })
    await client.edit(tab, current => {
      if (returnInto(current, draft, undefined, false).verdict === 'held') return current
      // Only the first message can be awaiting the host. Its cancellation
      // may finish after all the unsent ones have already come back.
      const prior = returnedBlocks.get(tab)
      const next = withReturned(current, draft, prior && prior.order <= order ? prior : undefined)
      returnedBlocks.set(tab, { ...next.block, order })
      return next.draft
    })
    cancelled.add(id)
  }
  if (client.status(tab) === 'saving') {
    await new Promise<void>(resolve => {
      const stop = revision.subscribe(() => {
        if (client.status(tab) !== 'saving') { queueMicrotask(() => stop()); resolve() }
      })
    })
  }
  if (client.status(tab) !== 'saved') throw new Error('Cancelled message has not been saved yet')
  cancelled.delete(id)
}

/** What the person chose in a notice settles the reason shown with it too. */
function choose(id: string, act: () => void): void {
  const before = client.status(id)
  act()
  if (client.status(id) !== before) dismissNotice(id)
}

/** Keep the acknowledgement on the workspace itself, without announcing each keystroke. */
export const draftProgress = computed(() => {
  void revision.value
  const id = activeTabId.value
  const status = id && client.status(id)
  return status === 'saved' || status === 'saving' || status === 'loading' ? status : undefined
})

/** Nothing stands in the open chat's feed yet. */
const feedEmpty = computed(() => !jsonlEntriesByTab.value.get(activeTabId.value ?? '')?.length)

/** A folder is called by its name, as its chat is; the whole path is one hover away. */
function withFolders(text: string, folders: readonly string[]): ComponentChildren {
  // A folder can lie in another one the text names too: the longer path is taken first.
  const folder = [...folders].sort((a, b) => b.length - a.length).find(path => text.includes(path))
  if (!folder) return text
  const at = text.indexOf(folder)
  return <>{withFolders(text.slice(0, at), folders)}<span class="ws-draft-folder" data-tooltip={folder}>{folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder}</span>
    {withFolders(text.slice(at + folder.length), folders)}</>
}

/** One notice per tab. A return reason stays visible alongside a conflict or failed save. */
export function DraftNotice() {
  void revision.value
  const id = activeTabId.value
  if (!id) return null
  const notice = notices.value.get(id)
  const recovery = recovered.get(id)
  const reason = choiceWarning(id) + (recovery && notice === recovery.text ? selectionWarning(id, recovery.selection) + notice : notice ?? '')
  const status = client.status(id)
  // Without a connection nothing can be saved: that is said once, and it is saved after it.
  const problem = status === 'conflict' || status === 'unsaved' && lostLink.value?.to !== 'workspace'
  if (reason && !problem) return <div role="alert" data-workspace-draft="notice" class={`ws-draft-status${feedEmpty.value ? ' over-empty' : ''}`}>
    <span><span>{withFolders(reason, recovery?.folders ?? [])}{back.value.has(id) && <><br />Your message is back in the input.</>}</span></span>
    <Button size="compact" onClick={() => dismissNotice(id)}>Dismiss</Button></div>
  if (!problem) return null
  const why = unanswered.get(id)?.replace(/\.$/, '')
  const text = {
    conflict: 'Draft changed in another page. Your local text is still here.',
    unsaved: `Draft could not be saved${why ? `: ${why}` : ''}. It will be tried again. Keep this page open.` }[status]
  return <div role={reason ? 'alert' : 'status'} data-workspace-draft={status} class="ws-draft-status">
    <span>{status === 'unsaved' && <i class="fas fa-triangle-exclamation" aria-hidden="true" />}
      <span>{reason && <>{reason}<br /></>}{text}</span></span>
    {status === 'conflict' && <div><Button size="compact" onClick={() => choose(id, () => client.resolve(id, false))}>Use workspace draft</Button>
      <Button size="compact" onClick={() => choose(id, () => client.resolve(id, true))}>Keep this draft</Button></div>}
    {status === 'unsaved' && <Button size="compact" onClick={() => client.refresh(id)}>Try now</Button>}
  </div>
}
