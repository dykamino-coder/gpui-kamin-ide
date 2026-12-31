// The hooks of the workspace and their approval.
import type { ChannelPort } from './connection'
import type { HookDraft, HookEntry, HooksByEvent, HookTemplate, HookTestResult, PendingPluginHookApproval, RestartResult, ShownHookReview } from './types'

export interface HooksApi {
  /** User hooks; positions in the result address save() and remove(). */
  list(): Promise<HooksByEvent>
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
  /** Answers once the review is saved. Pass it as it was shown: an outdated answer is refused. A bare id overwrites whatever is stored. */
  setPluginApproval(plugin: ShownHookReview | string, hashes: string[]): Promise<RestartResult>
  /** Leaves the review of these hooks for later: it is listed with `later` until the host starts anew. */
  putOffReview(plugin: Pick<PendingPluginHookApproval, 'pluginId' | 'hooks'>): Promise<void>
  /** Answers once the last saved review has reached the server, or failed to; `live`: open chats have it. */
  pluginApprovalUpload(pluginId: string): Promise<{ ok: boolean; error?: string; live?: boolean }>
}

export const hooksApi = (host: ChannelPort): HooksApi => ({
  list: async () => (await host.invoke<{ hooks?: HooksByEvent }>('hooks:list'))?.hooks ?? {},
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
  pluginApprovalUpload: (pluginId) => host.invoke<{ ok: boolean; error?: string; live?: boolean }>('hooks:plugin-approval-upload', pluginId),
  putOffReview: ({ pluginId, hooks }) => host.invoke<void>('hooks:put-off-review', pluginId, hooks.map(({ hash }) => hash)),
})
