// Answers to what a session asked: a permission, a tool call, an elicitation.
// Each goes only to the session that asked, never to all of them.
import { uniqueQuestionOwner } from '@kamin/bridge-client/transcript'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import type { PermissionDecision } from '../../shared/types'
import type { ConnectionManager } from '../ws/kaminide-tab'
import type { OpenTabs } from './open-tabs'

export class TabQuestions {
  constructor(private readonly open: OpenTabs) {}

  /** The one session that waits for this answer; none when two could. */
  private owner(asked: (connection: ConnectionManager) => boolean): ConnectionManager | undefined {
    return uniqueQuestionOwner(this.open.byId.values(), (tab) => asked(tab.connection))?.connection
  }

  respondPermission(requestId: string, decision: PermissionDecision, tabId?: string): void {
    // A card names its tab: request ids of different sessions can repeat.
    if (typeof tabId === 'string') {
      const connection = this.open.byId.get(tabId)?.connection
      if (connection?.hasPendingPermission(requestId)) connection.respondPermission(requestId, decision)
      // Answered elsewhere, cancelled, or the tab is gone: settle the card.
      else this.settle('permission-resolved', tabId, requestId)
      return
    }
    this.owner((c) => c.hasPendingPermission(requestId))?.respondPermission(requestId, decision)
  }

  respondElicitation(
    requestId: string,
    action: 'accept' | 'deny' | 'dismiss',
    content?: Record<string, unknown>,
    tabId?: string,
  ): void {
    if (typeof tabId === 'string') {
      const connection = this.open.byId.get(tabId)?.connection
      // The owning connection retains offline answers until the same session reconnects.
      if ((connection?.respondElicitation(requestId, action, content) ?? 'unknown') === 'unknown')
        this.settle('elicitation-resolved', tabId, requestId)
      return
    }
    this.owner((c) => c.hasPendingElicitation(requestId))?.respondElicitation(requestId, action, content)
  }

  respondMcp(requestId: string, result: unknown): void {
    const owner = this.owner((c) => c.hasPendingMcp(requestId))
    if (owner) owner.respondMcp(requestId, result)
    else console.warn('[mcp] respondMcp: no unique owner', requestId)
  }

  denyMcp(requestId: string, reason: string): void {
    const owner = this.owner((c) => c.hasPendingMcp(requestId))
    if (owner) owner.denyMcp(requestId, reason)
    else console.warn('[mcp] denyMcp: no unique owner', requestId)
  }

  private settle(event: 'permission-resolved' | 'elicitation-resolved', tabId: string, requestId: string): void {
    try {
      if (event === 'permission-resolved') emitPageEvent(this.open.window.webContents, 'permission-resolved', tabId, { requestId })
      else emitPageEvent(this.open.window.webContents, 'elicitation-resolved', tabId, { requestId })
    } catch {
      // A detached view reconciles its cards on the next workspace snapshot.
    }
  }
}
