//! A mirror is a read model. Only its current editor can commit a revision.
import { isAbsolute } from "node:path"
import { URI } from "vscode-uri"
import type { DocumentHost, HostDocument, HostTextEdit } from "../host-services.js"
import { needsConfirmation, type Approve } from "./workspace-resources.js"

// vscode-uri lowercases Windows drive letters. Keep the editor's actual key
// for RPC without folding file names on case-sensitive directories.
export function mirroredPath(host: DocumentHost, path: string): string {
  if (process.platform !== "win32" || !/^[a-z]:\\/i.test(path) || host.get(path)) return path
  const drive = path.charAt(0)
  const alternate = (drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()) + path.slice(1)
  return host.get(alternate) ? alternate : path
}

function revision(doc: HostDocument | undefined) {
  if (!doc?.owner || doc.complete !== true || typeof doc.dirty !== "boolean") return
  const version = doc.editorVersion ?? doc.version
  if (!isAbsolute(doc.uri) || !Number.isSafeInteger(version) || version < 0) return
  return { uri: doc.uri, owner: doc.owner, version, complete: true }
}

export async function requestEditor(host: DocumentHost, method: string, payload: unknown): Promise<boolean> {
  try { return await host.requestEditor?.(method, payload) === true }
  catch (err) { return editorFailure(method, err) }
}

export function editorFailure(method: string, err: unknown): false {
  const code: unknown = (err as NodeJS.ErrnoException | null)?.code
  const safe = typeof code === "string" && /^[A-Z_]{2,32}$/.test(code) ? code : "FAILED"
  console.warn(`Editor request ${method} failed (${safe})`)
  return false
}

export async function saveOwned(host: DocumentHost, doc: HostDocument | undefined): Promise<boolean> {
  const ref = revision(doc)
  return !!ref && await requestEditor(host, "kamin:editor:save", ref)
}

/** Edits of the revision the extension saw. */
export async function editOwned(host: DocumentHost, doc: HostDocument | undefined, edits: readonly HostTextEdit[]): Promise<boolean> {
  const ref = revision(doc)
  return !!ref && (!edits.length || await requestEditor(host, "kamin:editor:applyVersionedEdits", { ...ref, edits }))
}

interface Position { line: number; character: number }
interface Edit { range: unknown; newText: string }

function convert(edit: Edit) {
  if (typeof edit.newText !== "string" || "newEol" in edit || "snippet" in edit) return
  const range = edit.range as { start?: Position; end?: Position } | undefined
  const a = range?.start
  const b = range?.end
  if (!a || !b || ![a.line, a.character, b.line, b.character].every(n => Number.isSafeInteger(n) && n >= 0)) return
  if (a.line > b.line || (a.line === b.line && a.character > b.character)) return
  return {
    range: { startLine: a.line, startChar: a.character, endLine: b.line, endChar: b.character },
    text: edit.newText,
  }
}

export async function applyOwned(host: DocumentHost, entries: [unknown, Edit[]][], approve: Approve): Promise<boolean> {
  if (entries.length !== 1 || !entries[0]) return false
  const [target, batch] = entries[0]
  const uri = target instanceof URI ? target : URI.parse(String(target), true)
  if (uri.scheme !== "file") return false
  const path = mirroredPath(host, uri.fsPath)
  const ref = revision(host.get(path))
  if (ref?.uri !== path) return false
  const edits = batch.map(convert)
  if (edits.some(edit => !edit)) return false
  if (batch.some(needsConfirmation) && !await approve([{ path, action: "Edit" }])) return false
  return !edits.length || await requestEditor(host, "kamin:editor:applyVersionedEdits", { ...ref, edits })
}
