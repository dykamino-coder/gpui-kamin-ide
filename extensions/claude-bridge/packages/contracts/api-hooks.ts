import type { ExtensionSource } from './extension-source.js'

/** A ready hook from the server's library. */
export interface HookTemplate<Handler = Record<string, unknown>> {
  id: string
  title: string
  description: string
  event: string
  matcher?: string
  handler: Handler
  rationale: string
  category: string
  recommendedHost?: string
}

/** A hook in the settings of another program, which Bridge only reads. */
export interface ForeignHook {
  /** The same as long as the hook is not changed. */
  id: string
  event: string
  matcher?: string
  handler: Record<string, unknown>
  from: ExtensionSource
  enabled: boolean
}

/** One hook run in the server's audit log. */
export interface HookLogEntry {
  ts: number
  sessionId: string
  hookId: string
  event: string
  matcher?: string
  source: { kind: string; pluginId?: string; projectPath?: string }
  effectiveHost: string
  outcome: string
  exitCode: number
  durationMs: number
  stdoutPreview?: string
  stderrPreview?: string
}

/** Claude hooks: list, library, log, edit, test and plugin hook approval. */
export interface HooksApi {
  // Hooks
  hooksList(): Promise<{
    /** The person's own, which can be edited. */
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>
    /** Hooks of another program, like Claude Code: they can be turned off or copied. */
    others: ForeignHook[]
  }>
  hooksSetEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; error?: string }>
  /** Makes an own copy, to edit it; the original is turned off. */
  hooksCopy(id: string): Promise<{ ok: boolean; error?: string }>
  hooksListAll(cwd?: string): Promise<{
    hooks: Array<{
      event: string
      matcherIdx: number
      matcher?: string
      handler: Record<string, unknown>
      source: {
        kind: string
        from?: ExtensionSource
        pluginId?: string
        manifestPath?: string
        projectPath?: string
      }
    }>
  }>
  hooksGetLibrary(): Promise<{ templates: HookTemplate[] }>
  hooksGetLog(limit?: number): Promise<{ entries: HookLogEntry[] }>
  hooksClearLog(): Promise<{ ok: boolean; error?: string }>
  hooksActive(sessionId: string): Promise<{ hooks: Array<Record<string, unknown>> }>
  hooksInstallTemplate(templateId: string): Promise<{ ok: boolean; error?: string }>
  hooksDelete(event: string, matcherIdx: number, handlerIdx: number): Promise<{ ok: boolean; error?: string }>
  hooksSave(draft: {
    original?: { event: string; matcher?: string; handler: Record<string, unknown> }
    event: string
    matcher?: string
    handler: Record<string, unknown>
    index?: { matcherIdx: number; handlerIdx: number }
  }): Promise<{ ok: boolean; error?: string }>
  hooksTest(draft: {
    event: string
    matcher?: string
    handler: Record<string, unknown>
    mockPayload?: Record<string, unknown>
  }): Promise<{
    ok: boolean
    error?: string
    result?: {
      stdout: string
      stderr: string
      exitCode: number
      outcome: string
      durationMs: number
    }
    effectiveHost?: string
  }>
  hooksGetPluginApproval(pluginId: string): Promise<{ approved: boolean; hashes: string[] }>
  /** Hooks that wait for a review; with `owner` (a plugin id or `project:<folder>`),
   *  that owner's hooks, also when they were reviewed. */
  hooksListPendingPluginApprovals(owner?: string): Promise<
    Array<{
      pluginId: string
      hooks: Array<{
        event: string
        matcher?: string
        handler: Record<string, unknown>
        hash: string
      }>
      approvedHashes: string[]
    }>
  >
  /** `seen`: what the review showed. The host refuses to save a review of anything else. */
  hooksSetPluginApproval(
    pluginId: string,
    hashes: string[],
    seen?: { hooks?: string[]; approved: string[] },
    // live: the server has the decision, and open chats take it without a restart
  ): Promise<{ ok: boolean; error?: string; live?: boolean }>
  onPluginHooksAwaitingApproval(
    cb: (data: {
      pluginId: string
      hooks: Array<{
        event: string
        matcher?: string
        handler: Record<string, unknown>
        hash: string
      }>
      approvedHashes?: string[]
    }) => void,
  ): () => void
  /** A plugin's hook review was saved, in any page; sent again once the server has the plugins it allows. */
  onPluginHooksReviewed(cb: (pluginId: string) => void): () => void
}
