// Plugins, skills, agents, commands and connectors of the host as one list.
import type { ExtensionAsk, ExtensionList } from '@kamin/bridge-contracts/extension-item'
import type { ChannelPort } from './connection'
import type { Dispose } from './transport'

export interface ExtensionsApi {
  /** What the host has now. `cwd`: with the project's own extensions of that folder. */
  list(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads the files, the connectors and the server's report anew before it answers.
   * With `id` it also tries the connectors of that extension; an unknown id rejects. */
  check(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** The list of the host's own folder is another one: `version` is its new version.
   * Events start after the first `list()`, and a file edited by hand sends none. */
  onChanged(listener: (version: string) => void): Dispose
}

/** A host that does not know the channel is older than this client. */
async function call<T>(host: ChannelPort, channel: string, ask: object | undefined): Promise<T> {
  try {
    return await host.invoke<T>(channel, ...(ask ? [ask] : []))
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'UNSUPPORTED_CHANNEL') throw error
    throw Object.assign(new Error('The workspace host is older than this client and has no extensions list. Update the host.'), { code: 'UNSUPPORTED_CHANNEL' })
  }
}

export const extensionsApi = (host: ChannelPort): ExtensionsApi => ({
  list: (ask) => call(host, 'extensions:list', ask),
  check: (ask) => call(host, 'extensions:check', ask),
  onChanged: (listener) => host.on('extensions:changed', (version) => listener(String(version))),
})
