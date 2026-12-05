import type { WorkspaceDraft } from './workspace-draft'

/** An explicit offer; receiving or replaying it never changes a draft. */
export interface NavigationPanel {
  title: string
  detail: string
  choices?: Array<{ label: string; command: string }>
  restore?: { requestId: string; draft: WorkspaceDraft; acknowledge: string }
}
