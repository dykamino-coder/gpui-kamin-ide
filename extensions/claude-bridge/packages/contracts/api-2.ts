import type { ConnectionConfig } from './connection-types.js'
import type { ElicitationRequest } from './mcp-types.js'

export interface BridgeApi2 {
  /** The user's standing instructions for the CURRENT token. Appended to (never
   *  replacing) the technical system prompt; applied to the next session. */
  getBasePrompt(): Promise<string>
  setBasePrompt(text: string): Promise<boolean>
  saveTextAs(text: string, defaultName?: string): Promise<{ ok: boolean; error?: string; filePath?: string }>
  // ─── Settings ─────────────────────────────────────────
  getConfig(): Promise<ConnectionConfig>
  setConfig(config: ConnectionConfig): void
  forceSync(): Promise<{
    ok: boolean
    error?: string
    projectPath?: string | null
  }>
  getMachineId(): Promise<string>
  // ─── Working directory ────────────────────────────────
  getCwd(): Promise<string | null>
  onCwdChanged(callback: (cwd: string) => void): () => void
  onConfigReady(callback: (hasConfig: boolean) => void): () => void
  // ─── Folder picker ──────────────────────────────
  selectFolder(): Promise<string | null>
  // ─── Clipboard image ─────────────────────────────────
  saveClipboardImage(base64Data: string, mimeType: string): Promise<string>
  openImageDialog(): Promise<Array<{ path: string; base64: string; mimeType: string }>>
  openFileDialog(): Promise<Array<{
    path: string
    name: string
    ext: string
    base64: string
    mimeType: string
    isImage: boolean
  }>>
  transferFolder(request: import('@kamin/bridge-contracts/folder-transfer').FolderRequest): Promise<string>
  readUploadImage(path: string): Promise<string | null>
  saveDroppedFile(base64Data: string, name: string, operationId?: string): Promise<string>
  readFileAsBase64(filePath: string): Promise<{
    ok: boolean
    base64?: string
    mimeType?: string
    error?: string
  }>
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
  hooksGetLibrary(): Promise<{
    templates: Array<{
      id: string
      title: string
      description: string
      event: string
      matcher?: string
      handler: Record<string, unknown>
      rationale: string
      category: string
      recommendedHost?: string
    }>
  }>
  hooksGetLog(limit?: number): Promise<{
    entries: Array<{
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
    }>
  }>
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
  hooksListPendingPluginApprovals(): Promise<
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
  hooksSetPluginApproval(
    pluginId: string,
    hashes: string[],
  ): Promise<{ ok: boolean; error?: string; restartRequired?: boolean }>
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
  openExternal(url: string): Promise<boolean>
  // ─── Voice input (Whisper) ──────────────────────────
  whisperTranscribe(audioBase64: string, mimeType: string): Promise<{ text?: string; error?: string }>
  checkMicAccess(): Promise<string>
  nativeMicStart(): Promise<{ error?: string }>
  nativeMicStop(): Promise<{ audioBase64?: string; error?: string }>
  // ─── App info ───────────────────────────────────────
  getVersion(): string
  // ─── Elicitation (interactive prompts from Claude) ──
  onElicitationRequest(callback: (tabId: string, req: ElicitationRequest) => void): () => void
  respondElicitation(requestId: string, action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>, tabId?: string): void
  /** Receipt: the tab's elicitation was answered and left the host. */
  onElicitationResolved(callback: (tabId: string, data: { requestId: string }) => void): () => void
  // ─── AskUserQuestion widget ───────────────────────
  onAskUserQuestion(
    callback: (
      tabId: string,
      data: {
        requestId: string
        question: string
        options?: string[]
        plan?: string
        isPlanApproval?: boolean
      },
    ) => void,
  ): () => void
  respondAskUser(requestId: string, answer: string, tabId?: string): void
  /** Receipt: the question was answered, cancelled with its tab, or is unknown. */
  onAskUserResolved(callback: (tabId: string | null, data: { requestId: string }) => void): () => void
}
