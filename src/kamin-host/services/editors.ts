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
  const old = selections.get(uri)
  if (old?.length === sels.length && sels.every(({ anchor, active }, i) => {
    const prev = old[i]
    return anchor.line === prev?.anchor.line && anchor.character === prev.anchor.character
      && active.line === prev.active.line && active.character === prev.active.character
  })) return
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

type Ranges = SessionEditorSelection["ranges"]
const RANGE_FIELDS = 5
function validRange(value: unknown): value is NonNullable<Ranges>[number] {
  return Array.isArray(value) && value.length === RANGE_FIELDS && value.every(Number.isSafeInteger)
}

function sameRanges(a: Ranges, b: Ranges): boolean {
  if (!a || !b) return a === b
  return a.length === b.length && a.every((part, i) => part.every((v, j) => v === b[i]?.[j]))
}

function snapshot(raw: unknown): SessionEditorSelection | null {
  if (!raw || typeof raw !== "object") return null
  const { path, startLine, endLine, text, ranges } = raw as SessionEditorSelection
  if (typeof path !== "string" || !isAbsolute(path) || typeof text !== "string"
    || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || startLine < 1 || endLine < startLine) return null
  let expected = text.length
  if (ranges !== undefined) {
    if (!Array.isArray(ranges) || !ranges.length) return null
    expected = ranges.length - 1
    for (const part of ranges) {
      if (!validRange(part)) return null
      const [line, column, end, until, length] = part
      if (line < startLine || line > endLine || end < line || end > endLine + 1
        || column < 1 || until < 1 || length < 0 || (line === end && until - column !== length)) return null
      expected += length
      Object.freeze(part)
    }
    Object.freeze(ranges)
  }
  const limit = /[\uD800-\uDBFF]/u.test(text.charAt(MAX_SELECTION - 1)) ? MAX_SELECTION - 1 : MAX_SELECTION
  const kept = Math.max(expected, text.length) > limit ? `${text.slice(0, limit)}\n… [truncated]` : text
  return Object.freeze({ path, startLine, endLine, text: kept, ...(ranges && { ranges }) })
}

export function setSessionEditor(id: unknown, raw: unknown): void {
  if (typeof id !== "string" || !id) return
  const next = snapshot(raw)
  const prev = getSessionEditor(id)
  if (prev?.path === next?.path && prev?.startLine === next?.startLine
    && prev?.endLine === next?.endLine && prev?.text === next?.text && sameRanges(prev?.ranges, next?.ranges)) return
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
