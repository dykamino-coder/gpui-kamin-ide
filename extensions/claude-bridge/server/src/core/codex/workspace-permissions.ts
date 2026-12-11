import type { ChatPermissionPolicy } from '../../shared/permission-policy'
import type { AskForApproval, SandboxMode, SandboxPolicy } from './protocol'

/** Describe the host's workspace policy to Codex as well as enforcing it in
 * Bridge's tool gateway. Native execution remains disabled by the host. */
export function codexWorkspacePermissions(mode: ChatPermissionPolicy): {
  sandbox: SandboxMode
  approvalPolicy: AskForApproval
  sandboxPolicy: SandboxPolicy
} {
  switch (mode) {
    case 'readOnly':
      return {
        sandbox: 'read-only',
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'readOnly', networkAccess: false },
      }
    case 'bypassPermissions':
      return { sandbox: 'danger-full-access', approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } }
    case 'ask':
    case 'acceptEdits':
    case 'dontAsk':
      return {
        sandbox: 'workspace-write',
        approvalPolicy: mode === 'ask' ? 'on-request' : 'never',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      }
  }
}
