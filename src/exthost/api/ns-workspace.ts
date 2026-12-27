// `vscode.workspace` namespace (B1) — split from ns-data.ts so each stays
// under the 250-LOC ceiling. Folder + fs + findFiles + watchers are bridged
// to the host services via the injected `WorkspaceHost` (host-services.ts).
import { basename, relative } from "node:path"
import { minimatch } from "minimatch"
import { URI } from "vscode-uri"
import type { WorkspaceTarget } from "../api-kaminide.js"
import type { HostFileType } from "../host-services.js"
import type { WorkspaceFileOp } from "./classes-core.js"
import { FileType } from "./enums.js"
import type { NsHooks } from "./ns-builders.js"
import { buildConfiguration } from "./ns-config.js"
import type { DocumentsApi } from "./ns-documents.js"
import { applyOwned, editorFailure, requestEditor } from "./owner-requests.js"
import { Disposable, EventEmitter, noopEvent } from "./shared.js"
import { applyResources, pathOf } from "./workspace-resources.js"

/** Map the host's string file type to VS Code's `FileType` value (number;
 *  `FileType` is a const-object enum, not a TS type). */
function toFileType(t: HostFileType): number {
  if (t === "dir") return FileType.Directory
  if (t === "file") return FileType.File
  if (t === "symlink") return FileType.SymbolicLink
  return FileType.Unknown
}

/** A vscode GlobPattern is a string or a RelativePattern ({ pattern, … }). */
function patternOf(p: unknown): string {
  if (typeof p === "string") return p
  if (p && typeof p === "object" && "pattern" in p) return String((p).pattern)
  return "**/*"
}

function globMatch(rel: string, pattern: string): boolean {
  return minimatch(rel, pattern, { dot: true, nocase: process.platform === "win32" })
}

/** Workspace-relative POSIX path, or null if `abs` is outside `root`. */
function relPosix(root: string, abs: string): string | null {
  const rel = relative(root, abs).split(/[\\/]/).join("/")
  return rel.startsWith("..") ? null : rel
}

export function buildWorkspace(h: NsHooks, docs: DocumentsApi, extension = "Extension") {
  // Live folder lookup — read on each access so it tracks Open Folder (B1).
  const folders = () => {
    const path = h.workspaceHost.getFolderPath()
    return path ? [{ uri: URI.file(path), name: basename(path), index: 0 }] : undefined
  }
  const fsHost = h.workspaceHost.fs

  // onDidChangeWorkspaceFolders (B1b): fire a REAL diff when the host's open
  // folder changes (the d.ts contract guarantees at least one of added/removed
  // is non-empty). Single-root today, so a switch is removed:[old] + added:[new],
  // an open is added-only, a close is removed-only. We track the previous path
  // here rather than threading it through the host signature.
  const folderOf = (path: string) => ({ uri: URI.file(path), name: basename(path), index: 0 })
  const folderChange = new EventEmitter<{ added: readonly unknown[]; removed: readonly unknown[] }>()
  let prevFolderPath = h.workspaceHost.getFolderPath()
  h.workspaceHost.onDidChangeFolder((nextPath) => {
    if (nextPath === prevFolderPath) return
    const added = nextPath ? [folderOf(nextPath)] : []
    const removed = prevFolderPath ? [folderOf(prevFolderPath)] : []
    prevFolderPath = nextPath
    folderChange.fire({ added, removed })
  })
  const config = buildConfiguration(h)
  return {
    get workspaceFolders() { return folders() },
    workspaceFile: undefined,
    get name() { return folders()?.[0]?.name },
    get rootPath() { return h.workspaceHost.getFolderPath() ?? undefined },
    get textDocuments() { return docs.list() },
    notebookDocuments: [] as unknown[],
    isTrusted: true,
    trustedDomains: [] as string[],
    // Configuration (B2) — real layered get/has/inspect/update + change event.
    getConfiguration: config.getConfiguration,
    onDidChangeConfiguration: config.onDidChangeConfiguration,
    onDidChangeWorkspaceFolders: folderChange.event,
    onDidOpenTextDocument: docs.onDidOpen, onDidCloseTextDocument: docs.onDidClose,
    onDidChangeTextDocument: docs.onDidChange, onDidSaveTextDocument: docs.onDidSave,
    onWillSaveTextDocument: noopEvent,
    onDidCreateFiles: noopEvent, onDidDeleteFiles: noopEvent, onDidRenameFiles: noopEvent,
    onWillCreateFiles: noopEvent, onWillDeleteFiles: noopEvent, onWillRenameFiles: noopEvent,
    onDidOpenNotebookDocument: noopEvent, onDidCloseNotebookDocument: noopEvent,
    onDidChangeNotebookDocument: noopEvent, onDidSaveNotebookDocument: noopEvent,
    onDidGrantWorkspaceTrust: noopEvent,
    // Real filesystem (B1) — bridged to the host fs service. `uri` is a
    // vscode-uri URI; `.fsPath` gives the OS path the host service wants.
    fs: {
      async stat(uri: URI) {
        const s = await fsHost.stat(pathOf(uri))
        return { type: toFileType(s.type), ctime: s.ctimeMs, mtime: s.mtimeMs, size: s.size }
      },
      readFile: async (uri: URI) => await fsHost.readFile(pathOf(uri)),
      writeFile: async (uri: URI, content: Uint8Array) => { await fsHost.writeFile(pathOf(uri), content); },
      async readDirectory(uri: URI): Promise<[string, number][]> {
        const entries = await fsHost.readDirectory(pathOf(uri))
        return entries.map(([name, t]) => [name, toFileType(t)])
      },
      createDirectory: async (uri: URI) => { await fsHost.createDirectory(pathOf(uri)); },
      delete: async (uri: URI, options?: { recursive?: boolean; useTrash?: boolean }) => { await fsHost.delete(pathOf(uri), options?.recursive ?? false, options?.useTrash ?? false); },
      rename: async (source: URI, target: URI, options?: { overwrite?: boolean }) => { await fsHost.rename(pathOf(source), pathOf(target), options?.overwrite ?? false); },
      copy: async (source: URI, target: URI, options?: { overwrite?: boolean }) => { await fsHost.copy(pathOf(source), pathOf(target), options?.overwrite ?? false); },
      isWritableFileSystem: (scheme: string) => scheme === "file" ? true : undefined,
    },
    registerTextDocumentContentProvider: () => new Disposable(() => {}),
    registerFileSystemProvider: () => new Disposable(() => {}),
    registerTaskProvider: () => new Disposable(() => {}),
    registerNotebookSerializer: () => new Disposable(() => {}),
    asRelativePath: (p: unknown, includeWorkspaceFolder?: boolean) => {
      const folder = folders()?.[0]
      const target = p instanceof URI ? p.fsPath : String(p)
      if (!folder) return target
      const rel = relative(folder.uri.fsPath, target)
      if (rel.startsWith("..")) return target
      return includeWorkspaceFolder ? `${folder.name}/${rel}` : rel
    },
    getWorkspaceFolder: (uri: URI) => {
      const folder = folders()?.[0]
      if (!folder) return undefined
      const rel = relative(folder.uri.fsPath, uri.fsPath)
      return rel.startsWith("..") ? undefined : folder
    },
    updateWorkspaceFolders: () => true,
    // findFiles (B1b): glob-match the host file index. include/exclude are
    // string globs or RelativePattern; matched against workspace-rel paths.
    findFiles: async (include: unknown, exclude?: unknown, maxResults?: number) => {
      const inc = patternOf(include)
      const exc = exclude == null ? null : patternOf(exclude)
      const out: URI[] = []
      for (const f of await h.workspaceHost.listFiles()) {
        if (!globMatch(f.rel, inc)) continue
        if (exc && globMatch(f.rel, exc)) continue
        out.push(URI.file(f.abs))
        if (maxResults && out.length >= maxResults) break
      }
      return out
    },
    saveAll: (includeUntitled = false) =>
      requestEditor(h.workspaceHost.documents, "kamin:editor:saveAll", { includeUntitled }),
    // There is no shared transaction between editor and filesystem operations.
    applyEdit: async (edit: unknown) => {
      const we = edit as {
        entries?: () => [unknown, { range: unknown; newText: string }[]][]
        // Тип общий с WorkspaceEdit (classes-core) — не дублировать форму.
        fileOps?: WorkspaceFileOp[]
      }
      if (!we || typeof we.entries !== "function") return false
      try {
        const approve = async (files: WorkspaceTarget[]) =>
          await h.showMessage("warning", "Apply workspace changes?", ["Cancel", "Apply"], {
            workspaceEdit: { extension, files },
          }) === "Apply"
        const entries = we.entries()
        if (entries.length) return !we.fileOps?.length && await applyOwned(h.workspaceHost.documents, entries, approve)
        return !we.fileOps?.length || await applyResources(fsHost, we.fileOps, approve)
      } catch (err) { return editorFailure("WorkspaceEdit preflight", err) }
    },
    openTextDocument: docs.openTextDocument,
    openNotebookDocument: () => Promise.resolve({ uri: undefined }),
    // createFileSystemWatcher (B1b): glob-filter the host watcher's events.
    createFileSystemWatcher: (
      globPattern: unknown,
      ignoreCreate?: boolean,
      ignoreChange?: boolean,
      ignoreDelete?: boolean,
    ) => {
      const pattern = patternOf(globPattern)
      const onDidCreate = new EventEmitter<URI>()
      const onDidChange = new EventEmitter<URI>()
      const onDidDelete = new EventEmitter<URI>()
      const unsub = h.workspaceHost.watchFiles((events) => {
        const root = h.workspaceHost.getFolderPath()
        if (!root) return
        for (const ev of events) {
          const rel = relPosix(root, ev.path)
          if (rel === null || !globMatch(rel, pattern)) continue
          const uri = URI.file(ev.path)
          if (ev.kind === "add" || ev.kind === "addDir") { if (!ignoreCreate) onDidCreate.fire(uri) }
          else if (ev.kind === "change") { if (!ignoreChange) onDidChange.fire(uri) }
          else if (!ignoreDelete) onDidDelete.fire(uri)
        }
      })
      return {
        ignoreCreateEvents: Boolean(ignoreCreate),
        ignoreChangeEvents: Boolean(ignoreChange),
        ignoreDeleteEvents: Boolean(ignoreDelete),
        onDidCreate: onDidCreate.event, onDidChange: onDidChange.event, onDidDelete: onDidDelete.event,
        dispose() { unsub(); onDidCreate.dispose(); onDidChange.dispose(); onDidDelete.dispose() },
      }
    },
    decode: () => Promise.resolve(""),
    encode: () => Promise.resolve(new Uint8Array()),
  }
}
