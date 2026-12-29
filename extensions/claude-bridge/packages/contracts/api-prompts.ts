import type { ElicitationRequest, PermissionRequest } from './mcp-types.js'
import type { PermissionDecision } from './permission-policy.js'

/** Questions to the user: permission requests, elicitations and AskUserQuestion, with their receipts. */
export interface PromptsApi {
  // ─── MCP permissions ──────────────────────────────────
  onPermissionRequest(callback: (tabId: string, req: PermissionRequest) => void): () => void
  onPermissionResolved(callback: (tabId: string, data: { requestId: string }) => void): () => void
  /** `tabId` names the card's tab: only that tab's pending request is answered. */
  respondPermission(requestId: string, decision: PermissionDecision, tabId?: string): void
  // ─── Elicitation (interactive prompts from Claude) ──
  onElicitationRequest(callback: (tabId: string, req: ElicitationRequest) => void): () => void
  respondElicitation(requestId: string, action: 'accept' | 'deny' | 'dismiss', content?: Record<string, unknown>, tabId?: string): void
  /** Receipt: the tab's elicitation was answered and left the host. */
  onElicitationResolved(callback: (tabId: string, data: { requestId: string }) => void): () => void
  // ─── AskUserQuestion widget ───────────────────────
  onAskUserQuestion(callback: (tabId: string, data: AskUserQuestionCard & { requestId: string }) => void): () => void
  respondAskUser(requestId: string, answer: string, tabId?: string): void
  /** A page that runs a client tool answers its call with the tool's result, or refuses it. */
  respondMcp(requestId: string, result: { isError?: boolean; content: Array<{ type: string; text?: string; data?: string; mimeType?: string }> }): void
  denyMcp(requestId: string, reason: string): void
  /** Receipt: the question was answered, cancelled with its tab, or is unknown. */
  onAskUserResolved(callback: (tabId: string | null, data: { requestId: string }) => void): () => void
  /** The answer did not reach the tab's chat: the question is open again. */
  onQuestionUndelivered(
    callback: (tabId: string, data: { requestId: string; kind: 'askUser' | 'elicitation'; reason: string }) => void,
  ): () => void
  /** Every card the host still has. A page that was hidden missed the receipts of the others. */
  onQuestionsStanding(callback: (questions: StandingQuestion[]) => void): () => void
}

/** A card the host still has: the channel that brought it, its chat and its id. */
export type StandingQuestion = [channel: string, tabId: string | null, requestId: string]

/** One question of an AskUserQuestion call. */
export interface AskUserQuestionItem {
  header?: string
  question: string
  options?: string[]
  multiSelect?: boolean
}

/** The card a tab shows for AskUserQuestion or a plan approval. `question` and
 *  `options` repeat the first question for views that show only one. */
export interface AskUserQuestionCard {
  question: string
  options?: string[]
  questions?: AskUserQuestionItem[]
  plan?: string
  isPlanApproval?: boolean
  /** When the card was shown (ms). */
  askedAt?: number
}
