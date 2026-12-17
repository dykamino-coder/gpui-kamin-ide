/** Network draft: uploaded file references, without client preview data. */
export interface SubmissionDraft {
  text: string
  attachments: { path: string; name: string; ext: string }[]
}

/** Client composer state may retain image previews locally. */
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
  restore?: { requestId: string; draft: SubmissionDraft; acknowledge: string }
  restoreGrant?: { requestId: string; draft: SubmissionDraft }
}
