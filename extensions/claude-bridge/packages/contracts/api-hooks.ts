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
  recommendedHost?: 'local' | 'server'
}

/** How a saved hook review got to the server. */
export interface HookReviewUpload {
  ok: boolean
  error?: string
  /** The server has it, and open chats take it without a restart. */
  live?: boolean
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
    hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>>
  }>
  hooksListAll(cwd?: string): Promise<{
    hooks: Array<{
      event: string
      matcherIdx: number
      matcher?: string
      handler: Record<string, unknown>
      source: {
        kind: string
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
        installation?: string
        engines?: string[]
      }>
      approvedHashes: string[]
      /** Put off in this run of the program: no page opens it by itself. */
      later?: boolean
    }>
  >
  /** "Not now" to the review of these hooks: for every page, until the next start. */
  hooksPutOffReview(owner: string, hashes: string[], approved?: string[]): Promise<void>
  /** `seen`: what the review showed. The host refuses to save a review of anything else. */
  hooksSetPluginApproval(
    pluginId: string,
    hashes: string[],
    seen?: { hooks?: string[]; approved: string[]; program?: boolean },
  ): Promise<{ ok: boolean; error?: string }>
  /** Answers once the last saved review of this owner has reached the server, or failed to. */
  hooksPluginApprovalUpload(pluginId: string): Promise<HookReviewUpload>
  onPluginHooksAwaitingApproval(
    cb: (data: {
      pluginId: string
      hooks: Array<{
        event: string
        matcher?: string
        handler: Record<string, unknown>
        hash: string
        installation?: string
        engines?: string[]
      }>
      approvedHashes?: string[]
    }) => void,
  ): () => void
  /** A plugin's hook review was saved, in any page; sent again once the server has the plugins it allows. */
  onPluginHooksReviewed(cb: (pluginId: string) => void): () => void
}
