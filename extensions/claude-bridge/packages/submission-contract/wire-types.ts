export interface WorkspaceDraft {
  text: string
  attachments: { path: string; name: string; ext: string; dataUri?: string }[]
}

/** An explicit offer; receiving or replaying it never changes a draft. */
export interface NavigationPanel {
  id?: string
  title: string
  detail: string
  cancel?: string
  choices?: Array<{ label: string; command: string }>
  restore?: { requestId: string; draft: WorkspaceDraft; acknowledge: string }
  restoreGrant?: { requestId: string; draft: WorkspaceDraft }
}
