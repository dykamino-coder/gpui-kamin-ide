// The hook operations a client host executes (PP-4), declared with its host
// declaration. A name is added when clients learn an operation, and an unknown
// name is ignored, so neither side needs the other's version.
export const HOOK_OPERATIONS = [
  /** Runs a PreToolUse or PermissionRequest command before the call (`codexHookProtocol: 1`). */
  'pre-tool',
  /** Runs offered post hooks before delivering a Bridge tool's result, applies their decision, reports them (PP-1). */
  'post-tool',
  /** Checks task creation and completion (`taskCreationProtocol`, `taskCompletionProtocol`). */
  'task-hooks',
] as const
export type HookOperation = (typeof HOOK_OPERATIONS)[number]

/** The operations a client declared, bounded. A client that declares none (older than PP-4) is read from its flags. */
export function readHookOperations(
  declared: unknown,
  flags: { codexHookProtocol?: number; taskCreationProtocol?: number; taskCompletionProtocol?: number } = {},
): HookOperation[] {
  if (Array.isArray(declared)) return HOOK_OPERATIONS.filter((operation) => declared.slice(0, 32).includes(operation))
  return HOOK_OPERATIONS.filter((operation) =>
    operation === 'pre-tool'
      ? flags.codexHookProtocol === 1
      : operation === 'task-hooks' && (flags.taskCreationProtocol === 1 || flags.taskCompletionProtocol === 1),
  )
}
