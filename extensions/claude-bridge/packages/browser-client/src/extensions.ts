// Plugins, skills, agents, commands and connectors of the host as one list.
import type { DownloadProgress, ExtensionAsk, ExtensionChange, ExtensionInstallOptions, ExtensionList, ExtensionSource } from '@kamin/bridge-contracts/extension-item'
import type { ChannelPort } from './connection'
import { sendExtension, type ExtensionFiles, type InstallProgress } from './extension-files'
import type { Dispose } from './transport'

/** A plugin or a skill can also come as files: see `ExtensionFiles`. */
export type InstallSource = Exclude<ExtensionSource, { folder: string }> | ExtensionFiles
export interface InstallOptions extends ExtensionInstallOptions {
  /** Files: in bytes. A repository: in percent, and only the end for one folder of it. */
  onProgress?: (progress: InstallProgress) => void
}

export interface ExtensionsApi {
  /** What the host has now. `cwd`: with the project's own extensions of that folder. */
  list(ask?: ExtensionAsk): Promise<ExtensionList>
  /** Reads the files, the connectors and the server's report anew before it answers.
   * With `id` it also tries the connectors of that extension; an unknown id rejects. */
  check(ask?: ExtensionAsk & { id?: string }): Promise<ExtensionList>
  /** Changes run one after another on the host. Each answers when its files, the
   * connectors and the upload are done, with the extension as it is then. When the
   * person has one with the same id, it rejects with the code `EXTENSION_EXISTS` unless
   * `replace` is true. A plugin is only ever replaced by its marketplace's own copy. */
  install(source: InstallSource, options?: InstallOptions): Promise<ExtensionChange>
  /** Plugins only: takes what the marketplace or the repository has now. */
  update(id: string, options?: Pick<InstallOptions, 'onProgress'>): Promise<ExtensionChange>
  enable(id: string): Promise<ExtensionChange>
  disable(id: string): Promise<ExtensionChange>
  /** The person's own and plugins. One that is not there is removed already. */
  remove(id: string): Promise<ExtensionChange>
  /** The list of the host's own folder is another one: `version` is its new version.
   * Events start after the first `list()`, and a file edited by hand sends none. */
  onChanged(listener: (version: string) => void): Dispose
}

/** A host that does not know the channel is older than this client. */
async function call<T>(host: ChannelPort, channel: string, ...args: unknown[]): Promise<T> {
  try {
    return await host.invoke<T>(channel, ...args.filter((arg) => arg !== undefined))
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'UNSUPPORTED_CHANNEL') throw error
    throw Object.assign(new Error('The workspace host is older than this client and has no extensions list. Update the host.'), { code: 'UNSUPPORTED_CHANNEL' })
  }
}

/** Listens to the download of `of` while `run` goes on. */
async function downloading<T>(host: ChannelPort, of: string, onProgress: InstallOptions['onProgress'], run: () => Promise<T>): Promise<T> {
  const stop = onProgress && host.on('extensions:progress', (progress) => {
    const { of: other, percent } = progress as DownloadProgress
    if (other === of) onProgress({ done: percent, total: 100 })
  })
  try {
    return await run()
  } finally {
    stop?.()
  }
}

export const extensionsApi = (host: ChannelPort): ExtensionsApi => ({
  list: (ask) => call(host, 'extensions:list', ask),
  check: (ask) => call(host, 'extensions:check', ask),
  async install(source, { onProgress, ...options } = {}) {
    const known: ExtensionSource = 'files' in source || 'zip' in source
      ? { folder: await sendExtension(source, (request) => call<string>(host, 'extensions:folder', request), onProgress) }
      : source
    const install = () => call<ExtensionChange>(host, 'extensions:install', known, options.replace === undefined ? undefined : options)
    return 'git' in known ? downloading(host, known.git, onProgress, install) : install()
  },
  update: (id, { onProgress } = {}) => downloading(host, id, onProgress, () => call(host, 'extensions:update', id)),
  enable: (id) => call(host, 'extensions:enable', id),
  disable: (id) => call(host, 'extensions:disable', id),
  remove: (id) => call(host, 'extensions:remove', id),
  onChanged: (listener) => host.on('extensions:changed', (version) => listener(String(version))),
})
