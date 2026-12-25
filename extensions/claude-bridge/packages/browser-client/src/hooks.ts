// The hooks of the workspace and their approval.
import type { ForeignHook } from '@kamin/bridge-contracts/api-hooks'
import type { ChannelPort } from './connection'
import type { HookDraft, HookEntry, HooksByEvent, HookTemplate, HookTestResult, PendingPluginHookApproval, RestartResult, ShownHookReview } from './types'

export interface HooksApi {
  /** User hooks; positions in the result address save() and remove(). */
  list(): Promise<HooksByEvent>
  /** Hooks of another program, like Claude Code: to turn off or copy. */
  others(): Promise<ForeignHook[]>
  setEnabled(id: string, enabled: boolean): Promise<RestartResult>
  copy(id: string): Promise<RestartResult>
  /** User, project and plugin hooks with their source. */
  listAll(cwd?: string): Promise<HookEntry[]>
  library(): Promise<HookTemplate[]>
  installTemplate(templateId: string): Promise<RestartResult>
  save(draft: HookDraft): Promise<RestartResult>
  remove(event: string, matcherIdx: number, handlerIdx: number): Promise<RestartResult>
  /** Runs the handler once against `mockPayload` without storing it. */
  test(draft: Omit<HookDraft, 'index'> & { mockPayload?: Record<string, unknown> }): Promise<HookTestResult>
  pendingPluginApprovals(owner?: string): Promise<PendingPluginHookApproval[]>
  pluginApproval(pluginId: string): Promise<{ approved: boolean; hashes: string[] }>
  /** Pass the review as it was shown: an outdated answer is refused. A bare id overwrites whatever is stored. */
  setPluginApproval(plugin: ShownHookReview | string, hashes: string[]): Promise<RestartResult>
}

export const hooksApi = (host: ChannelPort): HooksApi => ({
  list: async () => (await host.invoke<{ hooks?: HooksByEvent }>('hooks:list'))?.hooks ?? {},
  others: async () => (await host.invoke<{ others?: ForeignHook[] }>('hooks:list'))?.others ?? [],
  setEnabled: (id, enabled) => host.invoke<RestartResult>('hooks:set-enabled', id, enabled),
  copy: (id) => host.invoke<RestartResult>('hooks:copy', id),
  listAll: async (cwd) =>
    (await host.invoke<{ hooks?: HookEntry[] }>('hooks:list-all', ...(cwd ? [cwd] : [])))?.hooks ?? [],
  library: async () => (await host.invoke<{ templates?: HookTemplate[] }>('hooks:get-library'))?.templates ?? [],
  installTemplate: (templateId) => host.invoke<RestartResult>('hooks:install-template', templateId),
  save: (draft) => host.invoke<RestartResult>('hooks:save', draft),
  remove: (event, matcherIdx, handlerIdx) =>
    host.invoke<RestartResult>('hooks:delete', event, matcherIdx, handlerIdx),
  test: (draft) => host.invoke<HookTestResult>('hooks:test', draft),
  pendingPluginApprovals: (owner) =>
    host.invoke<PendingPluginHookApproval[]>('hooks:list-pending-plugin-approvals', ...(owner ? [owner] : [])),
  pluginApproval: (pluginId) => host.invoke<{ approved: boolean; hashes: string[] }>('hooks:get-plugin-approval', pluginId),
  setPluginApproval: (plugin, hashes) => host.invoke<RestartResult>('hooks:set-plugin-approval', ...(typeof plugin === 'string' ? [plugin, hashes]
    : [plugin.pluginId, hashes, { hooks: plugin.hooks?.map(({ hash }) => hash), approved: plugin.approvedHashes }])),
})
