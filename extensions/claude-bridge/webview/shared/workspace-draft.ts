// Контракт черновика: только текст и ссылки на уже загруженные файлы.
export interface WorkspaceDraft {
  text: string
  attachments: { path: string; name: string; ext: string; dataUri?: string }[]
  outgoing?: { id: string; text: string; attachments: WorkspaceDraft['attachments'] }[]
}
export type WorkspaceDraftUpdate = { text: string; attachments?: WorkspaceDraft['attachments']; outgoing?: WorkspaceDraft['outgoing'] }
export interface WorkspaceDraftState { revision: number; value: WorkspaceDraft; manifest?: string }
export interface WorkspaceDraftWireState { revision: number; value: WorkspaceDraftUpdate; manifest?: string }
export interface WorkspaceDraftReply { accepted: boolean; state: WorkspaceDraftState }
export interface WorkspaceDraftWireReply { accepted: boolean; state: WorkspaceDraftWireState }
export const emptyDraft = (): WorkspaceDraft => ({ text: '', attachments: [] })
