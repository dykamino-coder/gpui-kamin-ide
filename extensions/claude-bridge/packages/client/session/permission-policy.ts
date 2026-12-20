/** Default for chats without a saved choice. Keep server/client menus in agreement. */
export const DEFAULT_WORKSPACE_PERMISSION = 'bypassPermissions' as const

export const PERMISSION_OPTIONS = [
  {
    value: 'ask',
    icon: 'fa-shield-halved',
    name: 'Manual',
    description: 'Use approval rules. Ask before tools that need approval.',
  },
  {
    value: 'readOnly',
    icon: 'fa-book-open',
    name: 'Plan',
    description: 'Read and plan only. Block edits and commands.',
  },
  {
    value: 'acceptEdits',
    icon: 'fa-code',
    name: 'Accept edits',
    description: 'Allow file edits. Ask before commands that need approval.',
  },
  { value: 'dontAsk', icon: 'fa-ban', name: 'Deny on prompt', description: 'Deny tools that would require approval.' },
  {
    value: 'bypassPermissions',
    icon: 'fa-shield-halved',
    name: 'Bypass permissions',
    description: 'Run tools without engine or Bridge approval questions.',
  },
] as const

export type PermissionDecision = 'allow_once' | 'allow_session' | 'always' | 'deny'
export type ChatPermissionPolicy = (typeof PERMISSION_OPTIONS)[number]['value']

/** Durable intent, distinct from the engine's last applied receipt. */
export type PermissionSelection = {
  workspace: ChatPermissionPolicy
  engine?: ChatPermissionPolicy | undefined
  origin: 'manual' | 'default'
  beforePlan?: { workspace: ChatPermissionPolicy; engine?: ChatPermissionPolicy | undefined }
  resetNotice?: boolean
}

export const PERMISSION_RESET_NOTICE =
  'Permissions for this chat were reset to the default (Bypass permissions). Choose another mode in the permissions menu.'

export function permissionSelection(value: unknown): PermissionSelection | undefined {
  const legacy = workspacePermission(value)
  if (legacy) return { workspace: legacy, engine: legacy, origin: 'manual' }
  if (!value || typeof value !== 'object') return
  const record = value as PermissionSelection
  const workspace = workspacePermission(record.workspace)
  if (!workspace || (record.origin !== 'manual' && record.origin !== 'default')) return
  return {
    workspace,
    engine: workspacePermission(record.engine),
    origin: record.origin,
    ...(record.beforePlan && workspacePermission(record.beforePlan.workspace)
      ? {
          beforePlan: {
            workspace: workspacePermission(record.beforePlan.workspace)!,
            engine: workspacePermission(record.beforePlan.engine),
          },
        }
      : {}),
  }
}

export function workspacePermission(value: unknown): ChatPermissionPolicy | undefined {
  if (value === 'default' || value === 'auto') return 'ask'
  if (value === 'plan') return 'readOnly'
  return PERMISSION_OPTIONS.find((option) => option.value === value)?.value
}

/** Gateway engines enforce bypass/deny in Bridge, using their normal native mode. */
export function nativePermission(policy: ChatPermissionPolicy, gateway: boolean): string {
  if (policy === 'ask') return 'default'
  if (policy === 'readOnly') return 'plan'
  if (gateway && (policy === 'bypassPermissions' || policy === 'dontAsk')) return 'default'
  return policy
}

/** A restrictive native receipt must never be labelled full bypass. */
export function effectivePermission(
  workspace: ChatPermissionPolicy,
  native: string | undefined,
  gateway: boolean,
): ChatPermissionPolicy | 'auto' {
  if (!native || (gateway && native === 'default') || native === 'bypassPermissions') return workspace
  const engine = workspacePermission(native)
  if (workspace === 'readOnly' || engine === 'readOnly') return 'readOnly'
  if (workspace === 'dontAsk' || engine === 'dontAsk') return 'dontAsk'
  if (workspace === 'ask') return 'ask'
  // Console 'auto' is the engine's own classifier, neither Manual nor bypass.
  if (native === 'auto') return 'auto'
  if (engine === 'ask') return 'ask'
  return engine ?? workspace
}
