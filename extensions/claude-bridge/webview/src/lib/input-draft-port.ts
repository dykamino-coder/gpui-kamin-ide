// The browser sets the port to the host's storage before the shared composer is mounted.
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'
export interface InputDraftPort {
  watch(tabId: string, apply: (value: WorkspaceDraft) => void): () => void
  save(tabId: string, value: WorkspaceDraft): void
  edit(tabId: string, change: (value: WorkspaceDraft) => WorkspaceDraft): void | Promise<void>
  restore?(tabId: string, value: WorkspaceDraft): Promise<boolean>
  ready(tabId: string): boolean
}
let port: InputDraftPort | undefined
// Фокус может опередить смену обработчика ввода на том же элементе.
export const draftTab = new WeakMap<HTMLTextAreaElement, string | null>()
export const inputDraftPort = (): InputDraftPort | undefined => port
export function installInputDraftPort(value: InputDraftPort): void { port = value }
