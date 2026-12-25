import type { ExtensionAsk, ExtensionList } from './extension-item.js'

/** Plugins, skills, agents, commands and connectors of this host as one list. */
export interface ExtensionsApi {
  listExtensions(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads everything anew first. With `id` it also tries the connectors of that
   *  extension; an unknown id rejects. */
  checkExtensions(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** The list of the host's own folder is another one. */
  onExtensionsChanged(cb: (version: string) => void): () => void
}
