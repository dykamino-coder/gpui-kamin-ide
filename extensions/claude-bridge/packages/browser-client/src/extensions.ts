// Plugins, skills, agents, commands and connectors of the host as one list.
import type { ExtensionAsk, ExtensionChange, ExtensionList, ExtensionSource } from '@kamin/bridge-contracts/extension-item'
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'

export interface ExtensionsApi {
  /** What the host has now. `cwd`: with the project's own extensions of that folder. */
  list(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads the files, the connectors and the server's report anew before it answers.
   * With `id` it also tries the connectors of that extension; an unknown id rejects. */
  check(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** Changes run one after another on the host. Each answers when its files, the
   * connectors and the upload are done, with the extension as it is then. The same
   * install once more replaces it and keeps its switch and options. */
  install(source: ExtensionSource): Promise<ExtensionChange>
  /** Plugins only: takes what the marketplace has now. */
  update(id: string): Promise<ExtensionChange>
  enable(id: string): Promise<ExtensionChange>
  disable(id: string): Promise<ExtensionChange>
  /** The person's own and plugins. One that is not there is removed already. */
  remove(id: string): Promise<ExtensionChange>
  /** The list of the host's own folder is another one: `version` is its new version.
   * Events start after the first `list()`, and a file edited by hand sends none. */
  onChanged(listener: (version: string) => void): Dispose
}

/** A host that does not know the channel is older than this client. */
async function call<T>(host: ChannelPort, channel: string, ask?: unknown): Promise<T> {
  try {
    return await host.invoke<T>(channel, ...(ask === undefined ? [] : [ask]))
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'UNSUPPORTED_CHANNEL') throw error
    throw Object.assign(new Error('The workspace host is older than this client and has no extensions list. Update the host.'), { code: 'UNSUPPORTED_CHANNEL' })
  }
}

export const extensionsApi = (host: ChannelPort): ExtensionsApi => ({
  list: (ask) => call(host, 'extensions:list', ask),
  check: (ask) => call(host, 'extensions:check', ask),
  install: (source) => call(host, 'extensions:install', source),
  update: (id) => call(host, 'extensions:update', id),
  enable: (id) => call(host, 'extensions:enable', id),
  disable: (id) => call(host, 'extensions:disable', id),
  remove: (id) => call(host, 'extensions:remove', id),
  onChanged: (listener) => host.on('extensions:changed', (version) => listener(String(version))),
})
