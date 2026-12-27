import type { ExtensionReview } from '@kamin/bridge-contracts/extension-review'

/** Trusted runtime metadata for a tool, separate from model-supplied input. */
export interface ToolCallContext {
  /** A chat is also the owner when the engine cannot distinguish callers. */
  fileChat?: string
  fileOwner?: string
  afterRead?: ((commit: () => void) => void) | undefined
  /** Owned by one live connection session, never supplied by the model. */
  todos?: { json?: string; readonly revision?: number }
  checkTaskChanges?: (ids: string[], createdIds: string[]) => Promise<string | undefined>
  /** Local capabilities advertised at connection startup. */
  availableTools?: readonly string[]
  /** Source tab that issued this MCP call. Used to route UI widgets back to the right chat. */
  tabId?: string | null
  /** Cancellation requested by the owning MCP task or session. */
  signal?: AbortSignal
  /** Explicit server deadline for a background MCP task, outside model input. */
  taskDeadlineMs?: number
  /** Upper bound before transport metadata. The sender checks the final frame. */
  resultByteLimit?: number
  /** Session working directory supplied by the connection, never model input. */
  cwd?: string
  shellOwner?: string
  /** Server returns its synchronized catalog after client authorization. */
  serverSkillCatalog?: boolean
  /** Actual tool activity; never pass input, file names or output to this callback. */
  onProgress?: () => void
  onOutput?: (chunk: string) => void
  /** Shows the person what the tool is about to do, in every permission mode. */
  askPerson?: (review: ExtensionReview) => Promise<{ allowed: true } | { allowed: false; reason: string }>
}
