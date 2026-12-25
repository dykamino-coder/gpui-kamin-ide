import type { ExtensionAsk, ExtensionChange, ExtensionList, ExtensionSource } from './extension-item.js'

/** Plugins, skills, agents, commands and connectors of this host as one list. */
export interface ExtensionsApi {
  listExtensions(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads everything anew first. With `id` it also tries the connectors of that
   *  extension; an unknown id rejects. */
  checkExtensions(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** Changes run one after another, each to its end. The same install once more
   *  replaces the files and keeps the options and the switch. */
  installExtension(source: ExtensionSource): Promise<ExtensionChange>
  updateExtension(id: string): Promise<ExtensionChange>
  enableExtension(id: string): Promise<ExtensionChange>
  disableExtension(id: string): Promise<ExtensionChange>
  removeExtension(id: string): Promise<ExtensionChange>
  /** The list of the host's own folder is another one. */
  onExtensionsChanged(cb: (version: string) => void): () => void
}
