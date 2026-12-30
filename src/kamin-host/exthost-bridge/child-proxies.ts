// Host-service proxies for the ext-host CHILD. The child runs the pure
// fs/compute services that only back extensions (config, storage, documents,
// editors) IN-PROCESS, exactly as the in-process host did — so those wire
// straight to the service modules. The shared, parent-owned surfaces (raw fs,
// the files of the project, sessions, the renderer link) cross the fork boundary as RPC.
import type { KaminSession, SessionsSnapshot } from "../../api/types.js"
import type { SessionsHost, StorageHost, WatchEvent, WorkspaceHost } from "../../exthost/host-services.js"
import { trackWrite } from "../confirm-writes.js"
import * as config from "../services/config.js"
import * as documents from "../services/documents.js"
import * as editors from "../services/editors.js"
import { writeBytes } from "../services/file-io.js"
import { recycler } from "../services/recycle.js"
import { sealSecret, type SecretRelay, unsealSecret } from "../services/secret-crypto.js"
import * as storage from "../services/storage.js"
import { getWorkspaceFolder, onWorkspaceChange } from "../services/workspace.js"
import { editorWrites } from "./editor-writes.js"
import { HOST_FILES, HOST_FS, HOST_SESSION } from "./protocol.js"

/** Capabilities the child orchestrator threads into the proxies. */
export interface ChildDeps {
  /** RPC to the parent process (host services it owns). */
  call: <T>(method: string, ...params: unknown[]) => Promise<T>
  /** host→renderer request relay (show*, editor writes, secret seal/unseal). */
  requestRenderer: SecretRelay
  /** Local fs-watch fan-out, fed by the parent's MIRROR_WATCH pushes. */
  watchFiles: (fn: (events: readonly WatchEvent[]) => void) => () => void
  /** Sessions mirror, fed by the parent's MIRROR_SESSIONS* pushes. */
  sessions: {
    snapshot: () => SessionsSnapshot | null
    active: () => KaminSession | null
    onChange: (fn: (s: SessionsSnapshot) => void) => { dispose(): void }
    onActiveChange: (fn: (s: KaminSession | null) => void) => { dispose(): void }
  }
}

export function buildWorkspaceHost(deps: ChildDeps): WorkspaceHost {
  const { call, requestRenderer } = deps
  const mutate = async (action: string, path: string, ...args: unknown[]) => {
    if (action !== "copy") storage.checkStoragePath(path)
    if (action === "rename" || action === "copy") storage.checkStoragePath(args[0] as string)
    await call(HOST_FS, action, path, ...args)
  }
  const docs: WorkspaceHost["documents"] = {
    requestEditor: (method, payload) => requestRenderer(method, payload),
    list: () => documents.listDocs(),
    get: (uri) => documents.getDoc(uri),
    open: (doc) => { documents.openFromDisk(doc) },
    onDidOpen: (fn) => documents.onDocOpen(fn),
    onDidChange: (fn) => documents.onDocChange(fn),
    onDidClose: (fn) => documents.onDocClose(fn),
    onDidSave: (fn) => documents.onDocSave(fn),
  }
  return {
    getFolderPath: () => getWorkspaceFolder().path,
    onDidChangeFolder: (fn) => onWorkspaceChange(fn),
    fs: {
      stat: (p) => call(HOST_FS, "stat", p),
      readFile: (p) => call(HOST_FS, "readFile", p),
      // Create-only publication must stay inside a single filesystem operation.
      recycler: () => recycler(storage.checkStoragePath),
      createExclusive: async (p, data) => {
        storage.checkStoragePath(p)
        await writeBytes(p, data, false);
      },
      writeFile: (p, data) => mutate("writeFile", p, data),
      readDirectory: (p) => call(HOST_FS, "readDirectory", p),
      createDirectory: (p) => mutate("createDirectory", p),
      delete: (p, recursive, useTrash) => mutate("delete", p, recursive, useTrash),
      rename: (src, dst, overwrite) => mutate("rename", src, dst, overwrite),
      copy: (src, dst, overwrite) => mutate("copy", src, dst, overwrite),
    },
    findFiles: (query) => call(HOST_FILES, "findFiles", query),
    containedPatterns: (patterns) => call(HOST_FILES, "containedPatterns", patterns),
    watchFiles: (fn) => deps.watchFiles(fn),
    config: {
      registerDefaults: (values) => { config.registerConfigDefaults(values) },
      getAll: () => config.getAllConfig(),
      inspect: (key) => config.inspectConfig(key),
      update: (key, value, target) => config.updateConfig(key, value, target),
      onDidChange: (fn) => config.onConfigChange(fn),
    },
    documents: docs,
    editors: {
      getActive: () => editors.getActiveEditor(),
      getSelections: (uri) => editors.getEditorSelections(uri),
      onDidChangeActive: (fn) => editors.onActiveEditorChange(fn),
      onDidChangeSelection: (fn) => editors.onEditorSelectionChange(fn),
      ...editorWrites(docs, (path) => call(HOST_FS, "stat", path), () => getWorkspaceFolder().path),
    },
  }
}

/** Identical to the in-process storage host: the storage service is a child
 *  singleton (it has its own fs); only secret seal/unseal relays to the renderer. */
export function buildStorageHost(requestRenderer: SecretRelay): StorageHost {
  // Only the latest seal for an extension/key may publish. Superseded
  // requests must also stop holding up the child's final storage drain.
  const pending = new Map<string, () => void>()
  return {
    globalGet: (extId, key) => storage.globalGet(extId, key),
    globalUpdate: (extId, key, value) => { storage.globalUpdate(extId, key, value) },
    globalKeys: (extId) => storage.globalKeys(extId),
    workspaceGet: (extId, key) => storage.workspaceGet(extId, key),
    workspaceUpdate: (extId, key, value) => { storage.workspaceUpdate(extId, key, value) },
    workspaceKeys: (extId) => storage.workspaceKeys(extId),
    secretGet: async (extId, key) => {
      const stored = storage.secretGet(extId, key)
      return stored === undefined ? undefined : await unsealSecret(requestRenderer, stored)
    },
    secretSet: (extId, key, value) => trackWrite(async () => {
      const id = JSON.stringify([extId, key])
      pending.get(id)?.()
      let cancel!: () => void
      const replaced = new Promise<void>(resolve => { cancel = resolve })
      pending.set(id, cancel)
      try {
        const sealed = await Promise.race([sealSecret(requestRenderer, value), replaced])
        // A replacement can arrive after the relay won the race but before
        // this continuation runs, or from a synchronous change listener.
        if (pending.get(id) === cancel && sealed !== undefined) storage.secretSet(extId, key, sealed)
      } finally {
        if (pending.get(id) === cancel) pending.delete(id)
      }
    }),
    secretDelete: (extId, key) => {
      const id = JSON.stringify([extId, key])
      pending.get(id)?.()
      pending.delete(id)
      storage.secretDelete(extId, key)
    },
    secretKeys: (extId) => storage.secretKeys(extId),
    onSecretChange: (extId, fn) => storage.onSecretChange(extId, fn),
    globalStorageDir: (extId) => storage.globalStorageDir(extId),
    isDefaultProfile: () => storage.isDefaultProfile(),
    logDir: (extId) => storage.logDir(extId),
    storageDir: (extId) => storage.storageDir(extId),
  }
}

/** Sessions live in the parent (the renderer drives them too): reads come from
 *  the local mirror, value-returning mutators round-trip over RPC. */
export function buildSessionsHost(deps: ChildDeps): SessionsHost {
  const { call } = deps
  return {
    getEditorSelection: editors.getSessionEditor,
    onEditorSelectionChange: editors.onSessionEditorChange,
    list: () => deps.sessions.snapshot(),
    getActive: () => deps.sessions.active(),
    onChange: (fn) => deps.sessions.onChange(fn),
    onActiveChange: (fn) => deps.sessions.onActiveChange(fn),
    createSession: (opts) => call<KaminSession>(HOST_SESSION, "create", opts.projectId, opts.name),
    setActiveSession: (id) => { void call(HOST_SESSION, "setActive", id) },
    updateSession: (id, patch) => call<KaminSession | null>(HOST_SESSION, "update", id, patch),
    deleteSession: (id) => { void call(HOST_SESSION, "delete", id) },
  }
}
