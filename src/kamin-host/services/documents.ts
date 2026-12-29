// The shell publishes full snapshots. Extensions observe the lifecycle of
// the URI and language, while save authority belongs to an editor lifetime.
import { snapshotChange } from "./snapshot-change.js"

/** One content change, renderer→host (0-based range, matches vscode's
 *  TextDocumentContentChangeEvent minus the Range class wrapping). */
export interface DocChange {
  range: { startLine: number; startChar: number; endLine: number; endChar: number }
  rangeOffset: number
  rangeLength: number
  text: string
}

export interface DocState {
  editorVersion?: number
  owner?: string
  complete?: boolean | undefined
  dirty?: boolean
  /** Absolute fsPath — the renderer's editor key. */
  uri: string
  languageId: string
  version: number
  content: string
}

type DocListener = (doc: DocState) => void
type ChangeListener = (doc: DocState, changes: readonly DocChange[]) => void

const docs = new Map<string, DocState>()
// A full-text refresh is another open for the same tab, not a new owner.
// Older shells have one implicit owner per path.
const owners = new Map<string, Set<string | undefined>>()
const openListeners = new Set<DocListener>()
const changeListeners = new Set<ChangeListener>()
const closeListeners = new Set<DocListener>()
const saveListeners = new Set<DocListener>()

/** Renderer opened a document (or first reported an already-open one). */
export function syncDocOpen(doc: DocState, owner?: string): void {
  const tabs = owners.get(doc.uri) ?? new Set<string | undefined>()
  tabs.add(owner)
  owners.set(doc.uri, tabs)
  const { owner: _untrusted, editorVersion: _ignored, ...snapshot } = doc
  const next: DocState = owner && typeof doc.complete === "boolean" ? { ...snapshot, owner } : snapshot
  const previous = docs.get(doc.uri)
  if (!previous) { publishOpen(next); return }
  if (previous.languageId !== next.languageId) {
    for (const fn of closeListeners) fn(previous)
    publishOpen(next)
    return
  }

  const changed = previous.content !== next.content
  // A different editor can start at zero. Keep the public version monotonic
  // without ever sending a synthetic version back to the owning editor.
  if (!Number.isSafeInteger(next.version) || next.version < 0) next.complete = false
  const minimum = previous.version + (changed ? 1 : 0)
  if (next.version < minimum) {
    next.editorVersion = next.version
    next.version = minimum
  }
  docs.set(next.uri, next)
  if (!changed) return
  const changes = [snapshotChange(previous, next)]
  for (const fn of changeListeners) fn(next, changes)
}

// Extensions can read a file before its first tab opens. Disk reads own no
// tab and must never overwrite a newer editor buffer while awaiting I/O.
export function openFromDisk(doc: DocState): void {
  const { owner: _discard, editorVersion: _ignored, ...snapshot } = doc
  if (!docs.has(doc.uri)) publishOpen(snapshot)
}

function publishOpen(doc: DocState): void {
  const stored = { ...doc }
  docs.set(doc.uri, stored)
  for (const fn of openListeners) fn(stored)
}

/** Apply incremental edits (by offset) + bump version. Changes are applied
 *  in descending-offset order so each splice leaves earlier offsets valid. */
export function syncDocChange(uri: string, changes: readonly DocChange[], version: number): void {
  const d = docs.get(uri)
  if (!d) return
  let content = d.content
  for (const c of [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
    content = content.slice(0, c.rangeOffset) + c.text + content.slice(c.rangeOffset + c.rangeLength)
  }
  const updated = { ...d, content, version: Math.max(version, d.version + 1) }
  delete updated.editorVersion
  // Legacy deltas carry no owner. Wait for a fresh full snapshot.
  if (d.owner) { updated.complete = false; updated.dirty = true }
  docs.set(uri, updated)
  for (const fn of changeListeners) fn(updated, changes)
}

/** Renderer relanguaged a model (plaintext → vue/go/… once the contributed
 *  language registered). Re-fire close→open so language clients re-register the
 *  doc under its REAL language — LSP selectors like `{language:'go'}` then match.
 *  Restored tabs mount + sync their doc before the language registers, so without
 *  this they stay `plaintext` forever and get no hover/definition/completion.
 *  Editor mirror is untouched (only doc:close drops it). No-op if unchanged. */
export function syncDocSetLanguage(uri: string, languageId: string): void {
  const d = docs.get(uri)
  if (!d || d.languageId === languageId) return
  for (const fn of closeListeners) fn(d) // LSP didClose under the old (wrong) language
  const updated = { ...d, languageId }
  docs.set(uri, updated)
  for (const fn of openListeners) fn(updated) // LSP didOpen under the real language
}

export function syncDocClose(uri: string, owner?: string): void {
  const tabs = owners.get(uri)
  if (tabs) {
    tabs.delete(owner)
    if (tabs.size) {
      const current = docs.get(uri)
      if (current && owner && current.owner === owner) docs.set(uri, { ...current, complete: false })
      return
    }
    owners.delete(uri)
  }
  const d = docs.get(uri)
  if (!d) return
  docs.delete(uri)
  for (const fn of closeListeners) fn(d)
}

export function syncDocSave(uri: string, owner?: string, version?: number): void {
  const d = docs.get(uri)
  if (d?.complete !== true || !owner || d.owner !== owner || (d.editorVersion ?? d.version) !== version) return
  if (!Number.isSafeInteger(version) || version < 0) return
  const saved = { ...d, dirty: false }
  docs.set(uri, saved)
  for (const fn of saveListeners) fn(saved)
}

export function listDocs(): DocState[] {
  return [...docs.values()]
}

export function getDoc(uri: string): DocState | undefined {
  return docs.get(uri)
}

export function onDocOpen(fn: DocListener): () => void { openListeners.add(fn); return () => { openListeners.delete(fn) } }
export function onDocChange(fn: ChangeListener): () => void { changeListeners.add(fn); return () => { changeListeners.delete(fn) } }
export function onDocClose(fn: DocListener): () => void { closeListeners.add(fn); return () => { closeListeners.delete(fn) } }
export function onDocSave(fn: DocListener): () => void { saveListeners.add(fn); return () => { saveListeners.delete(fn) } }
