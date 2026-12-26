import { readWorkspaceSync, withFileView, type WorkspaceSyncRequest } from '@kamin/bridge-contracts/workspace-protocol'
import { isFinal, type SubmissionUpdate } from '@kamin/bridge-submissions'

/** The messages this page has not heard the outcome of, by chat. The host's
 *  snapshot leaves out what is over and draws nothing, so after a lost
 *  connection the page names these: their outcome may have come meanwhile. */
export class WaitingReceipts {
  private readonly chats = new Map<string, Set<string>>()

  /** A command this page sends. */
  sent(channel: string | undefined, args: readonly unknown[] = []): void {
    if (channel === 'pty-submit-text') this.add(args[0], args[2])
  }

  /** An event the host sends. */
  heard(channel: string | undefined, args: readonly unknown[] = []): void {
    if (channel === 'tab:closed') this.chats.delete(args[0] as string)
    if (channel !== 'session:submission') return
    const update = args[1] as SubmissionUpdate | null | undefined
    if (!update?.id) return
    if (isFinal(update) || update.fallbackQueue?.consumed || update.fallbackQueue?.dismissed) this.remove(args[0], update.id)
    else if (update.state) this.add(args[0], update.id)
  }

  /** The arguments of a `workspace:sync` as they go out. */
  sync(args: readonly unknown[] = [], fileViewId?: string): [WorkspaceSyncRequest] {
    const request = readWorkspaceSync(args)
    const [named] = fileViewId ? withFileView(request, fileViewId) : [request]
    return [{ ...named, waiting: [...this.chats].flatMap(([tabId, ids]) => [...ids].map((id): [string, string] => [tabId, id])) }]
  }

  private add(tabId: unknown, id: unknown): void {
    if (typeof tabId !== 'string' || typeof id !== 'string' || !id) return
    const ids = this.chats.get(tabId)
    if (ids) ids.add(id)
    else this.chats.set(tabId, new Set([id]))
  }

  private remove(tabId: unknown, id: string): void {
    const ids = this.chats.get(tabId as string)
    if (ids?.delete(id) && !ids.size) this.chats.delete(tabId as string)
  }
}