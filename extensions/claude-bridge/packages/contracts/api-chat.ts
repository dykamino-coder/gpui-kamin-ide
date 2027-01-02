import type { FilePanelSelection } from './file-panel-state.js'
import type { SubmissionAction, SubmissionUpdate } from '@kamin/bridge-submissions'
import type { McpActivity } from './mcp-types.js'
import type { SessionUsage } from './engine-types.js'
import type { ConversationCostTotals } from './conversation-cost.js'
import type { SessionActivityUpdate, TurnStopState } from '@kamin/bridge-client/protocol'
import type { RefusalRestore, WorkspaceDraft, WorkspaceDraftState, WorkspaceDraftUpdate, WorkspaceDraftWireReply } from './workspace-draft.js'

/** Commands and updates shared by the IDE chat and embedded workspace clients. */
export interface SubmissionApi {
  /** Escape: stop the turn and return every message no engine has taken yet
   *  (each as a refusal its sending view returns to its draft, once). */
  escapeSession(tabId: string, dismissedQueueIds?: string[], mode?: 'restore'): void
  /** Take back the drafts (text and attachments) of this tab's refused
   *  messages, all or these ids; the host hands each out once. */
  claimRefusalRestores(
    tabId: string,
    ids?: string[],
  ): Promise<RefusalRestore[]>
  resolveKeptRefusal(tabId: string, id: string, action: 'restore' | 'discard'): Promise<'done' | 'missing'>
  /** A message's whole draft by id: a view gets only a preview of a long one. */
  submissionDraft(tabId: string, id: string): Promise<WorkspaceDraft | null>
  /** Take host-held queued messages of the tab back out of its queue; every page's receipts follow. */
  dismissQueued(tabId: string, ids: string[]): Promise<void>
  /** The tab's composer draft the host keeps for every page, and a change to it at `revision`. */
  getWorkspaceDraft(tabId: string): Promise<WorkspaceDraftState>
  updateWorkspaceDraft(
    tabId: string,
    revision: number,
    value: WorkspaceDraftUpdate,
    over?: number,
  ): Promise<WorkspaceDraftWireReply>
  /** The person has read what the host says beside a recovered draft. */
  dismissDraftNotice(tabId: string): Promise<void>
  submissionAction(
    tabId: string,
    id: string,
    action: SubmissionAction,
    dialogEpoch?: string,
  ): void
  onSubmission(callback: (tabId: string, data: SubmissionUpdate) => void): () => void
}

/** One chat: console input and output, messages and their receipts, the editor selection, title, usage and activity. */
export interface ChatApi extends SubmissionApi {
  // ─── PTY (per-tab) ────────────────────────────────────
  sendInput(tabId: string, data: string): void
  /** Abort upstream + SIGINT CLI; optional host queue IDs only dismiss restored display rows. */
  interruptSession(tabId: string, dismissedQueueIds?: string[]): void
  /** The person has read that a Stop was lost. */
  dismissStop(tabId: string): void
  /** The user is typing in a chat its server put to sleep: start the CLI now. */
  warmSession(tabId: string): void
  /** Submit a full user message via server-side paste + quiet-window Enter gate. */
  submitText(
    tabId: string,
    text: string,
    submissionId?: string,
    original?: { text: string; attachments: Array<{ path: string; name: string; ext: string; dataUri?: string }> },
  ): void
  resize(tabId: string, cols: number, rows: number): void
  /** `mark` names a console frame the server holds its CLI for until a view
   *  reports it drawn (reportTerminalDrawn); absent on unstamped output.
   *  screen: data is the chat's whole console so far, in place of what this
   *  view draws; the output that follows continues it. */
  onOutput(callback: (tabId: string, data: string, mark?: number, screen?: boolean) => void): () => void
  /** This view starts to draw the console of 	abId and does not have what it
   *  printed before: it comes as an onOutput with screen. */
  attachConsole(tabId: string): void
  /** The person can see the console, independent of cached terminal output. */
  showConsole(tabId: string, visible: boolean): void
  /** Console output of these chats did not reach this view (it was hidden, or
   *  refused it): what it draws of them is no longer the whole console. */
  onOutputMissed(callback: (tabIds: string[]) => void): () => void
  /** This view's console of `tabId` has parsed every frame up to `mark`;
   *  null: it no longer draws that console. */
  reportTerminalDrawn(tabId: string, mark: number | null): void
  onExit(callback: (tabId: string, code: number) => void): () => void
  /** Снимок редактора привязан к чату и при чтении, и при обновлении. */
  onEditorSelection(callback: (tabId: string, selection: FilePanelSelection | null) => void): () => void
  getEditorSelection(tabId: string): Promise<{ tabId: string; selection: FilePanelSelection | null } | null>
  // ─── MCP activity (per-tab) ───────────────────────────
  onMcpActivity(callback: (tabId: string, call: McpActivity) => void): () => void
  // ─── Session Title ─────────────────────────────────
  onSessionTitle(callback: (tabId: string, title: string) => void): () => void
  // ─── Session usage (limits / context) ─────────────
  onSessionUsage(callback: (tabId: string, usage: SessionUsage) => void): () => void
  // ─── Conversation cost over the whole journal (server) ───
  onSessionCost(callback: (tabId: string, cost: ConversationCostTotals) => void): () => void
  // ─── Session activity (OSC spinner) ──────────────────────
  onSessionActivity(callback: (tabId: string, data: SessionActivityUpdate) => void): () => void
  /** What became of the person's Stop of the running turn, the same for every view of the chat. */
  onSessionStop(callback: (tabId: string, stop: TurnStopState | null) => void): () => void
}
