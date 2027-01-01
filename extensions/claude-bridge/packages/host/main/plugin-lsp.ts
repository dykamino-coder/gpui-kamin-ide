import path from 'node:path'
import { LSP_DIAGNOSTICS_WAIT_MS } from './plugin-lsp-documents'
import { discoverPluginLspConfigs, matchLspLanguage, type PluginLspConfig } from './plugin-lsp-config'
import { fileUri, LspProcess } from './plugin-lsp-process'
import { errorText } from '@kamin/bridge-contracts/error-text'

export * from './plugin-lsp-frames'
export { matchLspLanguage } from './plugin-lsp-config'
export { LspDocuments, LSP_DIAGNOSTICS_WAIT_MS, LSP_MAX_OPEN_DOCUMENTS } from './plugin-lsp-documents'

export interface PluginLspSummary {
  id: string
  pluginId: string
  serverKey: string
  extensions: string[]
  initialized: boolean
  error?: string
}

let resolveProject: (tabId: string | null | undefined, file: string) => string | undefined = (_tabId, file) => path.dirname(file)

export function setPluginLspProjectResolver(resolver: typeof resolveProject): void {
  resolveProject = resolver
}

class PluginLspManager {
  private definitions: PluginLspConfig[] = []
  private instances = new Map<string, LspProcess>()
  private instanceOwners = new Map<string, Set<string>>()
  private tabInstances = new Map<string, Set<string>>()
  private activeTabs = new Set<string>()

  private discovery?: Promise<void>

  refresh(): Promise<void> {
    return this.discovery ??= discoverPluginLspConfigs()
      .then(configs => { this.definitions = configs })
      .finally(() => { this.discovery = undefined })
  }

  activateTab(tabId: string): void { this.activeTabs.add(tabId) }

  async stopTab(tabId: string): Promise<void> {
    this.activeTabs.delete(tabId)
    const keys = this.tabInstances.get(tabId)
    this.tabInstances.delete(tabId)
    if (!keys) return
    const stopping: Promise<void>[] = []
    for (const key of keys) {
      const owners = this.instanceOwners.get(key)
      owners?.delete(tabId)
      if (owners && owners.size > 0) continue
      this.instanceOwners.delete(key)
      const instance = this.instances.get(key)
      this.instances.delete(key)
      if (instance) stopping.push(instance.stop())
    }
    await Promise.all(stopping)
  }

  private ownInstance(tabId: string, instanceKey: string): boolean {
    if (!this.activeTabs.has(tabId)) return false
    if (!this.instanceOwners.has(instanceKey)) this.instanceOwners.set(instanceKey, new Set())
    this.instanceOwners.get(instanceKey)!.add(tabId)
    if (!this.tabInstances.has(tabId)) this.tabInstances.set(tabId, new Set())
    this.tabInstances.get(tabId)!.add(instanceKey)
    return true
  }

  private async matching(file: string, tabId?: string | null, signal?: AbortSignal): Promise<LspProcess | undefined> {
    signal?.throwIfAborted()
    if (this.definitions.length === 0) await this.refresh()
    signal?.throwIfAborted()
    const projectRoot = resolveProject(tabId, file) ?? path.dirname(file)
    const errors: string[] = []
    for (const config of this.definitions) {
      const languageId = matchLspLanguage(config.extensionToLanguage, file)
      if (!languageId) continue
      const instanceKey = `${config.id}::${path.resolve(projectRoot)}`
      // Even a failed first file read leaves a running server. Claim it
      // before startup so closing the final tab always releases it.
      if (tabId && !this.ownInstance(tabId, instanceKey)) return undefined
      let process = this.instances.get(instanceKey)
      if (!process) {
        process = new LspProcess(config, projectRoot)
        this.instances.set(instanceKey, process)
      }
      try {
        await process.start()
        signal?.throwIfAborted()
        await process.syncDocument(file, languageId, signal)
        signal?.throwIfAborted()
        if (tabId && !this.activeTabs.has(tabId)) return undefined
        // Claude Code assigns an extension to the first valid LSP server;
        // later matching servers remain idle.
        return process
      } catch (error) {
        signal?.throwIfAborted()
        errors.push(`${config.id}: ${errorText(error)}`)
      }
    }
    if (errors.length) throw new Error(errors.join('\n'))
    return undefined
  }

  /** undefined: no plugin server serves the file, so nobody was asked. */
  async request(file: string, method: string, params: Record<string, unknown>, tabId?: string | null, signal?: AbortSignal): Promise<any[] | undefined> {
    const process = await this.matching(file, tabId, signal)
    if (!process) return undefined
    const textDocument = { uri: fileUri(file) }
    return [await process.requests.send(method, { textDocument, ...params }, undefined, signal)]
  }

  /** undefined: no plugin server reports diagnostics for the file. */
  async getDiagnostics(file: string, tabId?: string | null, signal?: AbortSignal): Promise<any[] | undefined> {
    const process = await this.matching(file, tabId, signal)
    if (!process?.config.diagnostics) return undefined
    const uri = fileUri(file)
    // Wait for the publish that follows the last didOpen/didChange instead of
    // a fixed pause: never answer with diagnostics of an earlier content.
    if (!await process.documents.whenReady(uri, LSP_DIAGNOSTICS_WAIT_MS, signal)) {
      signal?.throwIfAborted()
      throw new Error(`LSP ${process.config.id} published no diagnostics for the current content of ${file} within ${LSP_DIAGNOSTICS_WAIT_MS} ms`)
    }
    return process.documents.diagnostics(uri)
  }

  async list(): Promise<PluginLspSummary[]> {
    await this.refresh()
    const byId = new Map<string, LspProcess>()
    for (const instance of this.instances.values()) {
      if (!byId.has(instance.config.id) || instance.initialized) byId.set(instance.config.id, instance)
    }
    return this.definitions.map(config => {
      const running = byId.get(config.id)
      return {
        id: config.id,
        pluginId: config.pluginId,
        serverKey: config.serverKey,
        extensions: Object.keys(config.extensionToLanguage),
        initialized: running?.initialized ?? false,
        error: config.transport === 'socket'
          ? 'Socket transport requires an external adapter and is not supported by the Kamin bridge host'
          : running?.error,
      }
    })
  }

  async restart(): Promise<void> {
    const running = [...this.instances.values()]
    this.instances.clear()
    this.instanceOwners.clear()
    this.tabInstances.clear()
    await Promise.all(running.map(instance => instance.stop()))
    // A scan started before plugin installation may still have the old manifest.
    await this.discovery?.catch(() => undefined)
    await this.refresh()
  }
}

export const pluginLspManager = new PluginLspManager()
