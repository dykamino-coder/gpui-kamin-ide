import type { ExtensionAsk, ExtensionChange, ExtensionInstallOptions, ExtensionList, ExtensionSource, DownloadProgress } from './extension-item.js'
import type { FolderRequest } from './folder-transfer.js'

/** Plugins, skills, agents, commands and connectors of this host as one list. */
export interface ExtensionsApi {
  listExtensions(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads everything anew first. With `id` it also tries the connectors of that
   *  extension; an unknown id rejects. */
  checkExtensions(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** Changes run one after another, each to its end. What an install
   *  replaces keeps its switch, and a plugin its options. */
  installExtension(source: ExtensionSource, options?: ExtensionInstallOptions): Promise<ExtensionChange>
  /** Sends the files of a folder to install; `begin` answers with its id. */
  sendExtensionFolder(request: FolderRequest): Promise<string>
  updateExtension(id: string): Promise<ExtensionChange>
  enableExtension(id: string): Promise<ExtensionChange>
  disableExtension(id: string): Promise<ExtensionChange>
  removeExtension(id: string): Promise<ExtensionChange>
  /** The download of a repository that this page installs or updates. */
  onExtensionProgress(cb: (progress: DownloadProgress) => void): () => void
  /** The list of the host's own folder is another one. */
  onExtensionsChanged(cb: (version: string) => void): () => void
}
