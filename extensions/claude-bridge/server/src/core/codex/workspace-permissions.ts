import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { AskForApproval, SandboxMode, SandboxPolicy } from './protocol'

/** Bridge tools operate on the client's host, outside the app-server filesystem.
 * Its gateway enforces workspace permissions and owns approval cards. Native
 * execution remains disabled; local writable roots cannot describe the host. */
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
    case 'ask':
    case 'acceptEdits':
    case 'dontAsk':
    case 'bypassPermissions':
      return {
        // Thread start/resume has no externalSandbox variant. Each turn supplies
        // the external policy below before the model can call a Bridge tool.
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
      }
  }
}
