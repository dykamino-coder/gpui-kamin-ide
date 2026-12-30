//! Зеркала редактора VS Code и независимых редакторов сессий.
import { isAbsolute } from "node:path"
import type { SessionEditorSelection } from "../../exthost/host-services.js"

// Active-editor + selection mirror (B5b-2a). The renderer (Monaco) is the
// source of truth for which document is focused and where the cursor/selection
// is; it reports over the WS and this store mirrors it so the extension host's
// `window.activeTextEditor` / `onDidChangeTextEditorSelection` reflect reality.
// Single-editor layout for now: the active doc is the visible one.

/** A selection as the renderer reports it вЂ” 0-based, anchor + active. */
export interface HostSelection {
  anchor: { line: number; character: number }
  active: { line: number; character: number }
}

let activeUri: string | null = null
const selections = new Map<string, HostSelection[]>()
const activeListeners = new Set<(uri: string | null) => void>()
const selectionListeners = new Set<(uri: string, sels: readonly HostSelection[]) => void>()

/** Renderer focused an editor (or cleared focus with `null`). */
export function setActiveEditor(uri: string | null): void {
  if (uri === activeUri) return
  activeUri = uri
  for (const fn of activeListeners) fn(uri)
}

/** Renderer's cursor/selection moved in `uri`. */
export function setEditorSelections(uri: string, sels: HostSelection[]): void {
  // The shell reports a selection an extension has set once more.
  if (JSON.stringify(selections.get(uri)) === JSON.stringify(sels)) return
  selections.set(uri, sels)
  for (const fn of selectionListeners) fn(uri, sels)
}

/** Drop a closed editor's tracked selection (and clear active if it was it). */
export function dropEditor(uri: string): void {
  selections.delete(uri)
  if (activeUri === uri) setActiveEditor(null)
}

export function getActiveEditor(): string | null { return activeUri }
export function getEditorSelections(uri: string): readonly HostSelection[] { return selections.get(uri) ?? [] }

export function onActiveEditorChange(fn: (uri: string | null) => void): () => void {
  activeListeners.add(fn); return () => { activeListeners.delete(fn) }
}
export function onEditorSelectionChange(fn: (uri: string, sels: readonly HostSelection[]) => void): () => void {
  selectionListeners.add(fn); return () => { selectionListeners.delete(fn) }
}

// У двух сессий бывает один путь и разное выделение. Указатель активного
// редактора VS Code здесь неприменим даже при совпадении путей.
const MAX_SELECTION = 40_000
const sessionEditors = new Map<string, SessionEditorSelection>()
const sessionListeners = new Set<(sessionId: string) => void>()

function snapshot(raw: unknown): SessionEditorSelection | null {
  if (!raw || typeof raw !== "object") return null
  const { path, startLine, endLine, text } = raw as SessionEditorSelection
  if (typeof path !== "string" || !isAbsolute(path) || typeof text !== "string"
    || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) return null
  return Object.freeze({ path, startLine, endLine, text: text.length > MAX_SELECTION ? `${text.slice(0, MAX_SELECTION)}\n… [truncated]` : text })
}

export function setSessionEditor(id: unknown, raw: unknown): void {
  if (typeof id !== "string" || !id) return
  const next = snapshot(raw)
  const prev = getSessionEditor(id)
  if (prev?.path === next?.path && prev?.startLine === next?.startLine
    && prev?.endLine === next?.endLine && prev?.text === next?.text) return
  if (next) sessionEditors.set(id, next)
  else sessionEditors.delete(id)
  for (const listener of sessionListeners) listener(id)
}

export function getSessionEditor(id: string): SessionEditorSelection | null {
  return sessionEditors.get(id) ?? null
}

export function onSessionEditorChange(listener: (id: string) => void): { dispose(): void } {
  sessionListeners.add(listener)
  return { dispose: () => { sessionListeners.delete(listener) } }
}
