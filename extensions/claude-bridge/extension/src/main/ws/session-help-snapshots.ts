import type { AgentEngineInfo, SubmissionUpdate } from '../../shared/types'
import { chatCommands, sessionHelp, skillCommands } from '../../../../webview/shared/session-commands'

type Skills = Parameters<typeof skillCommands>[0]

/** A help card is a result of one invocation, never a view of the current engine.
 * Keep the resolved result in the host across renderer reloads and reconnects.
 * New IDs read the conversation's current project; duplicates share that read. */
export class SessionHelpSnapshots {
  private cards = new Map<string, Promise<SubmissionUpdate>>()

  /** A read `/help` receipt without its card: resolve the card, then hand the
   *  receipt with it to `redispatch`. True when the receipt waits for it. */
  intercept(
    msg: { type: string },
    info: (engine: string | undefined) => AgentEngineInfo,
    read: () => Promise<Skills>,
    redispatch: (receipt: SubmissionUpdate) => void,
  ): boolean {
    const receipt = msg as SubmissionUpdate & { type: string }
    if (msg.type !== 'session:submission' || receipt.localResponseKind !== 'session-help') return false
    if (receipt.state !== 'read' || receipt.localResponseTitle) return false
    void this.resolve(receipt, info(receipt.localResponseEngine), read).then(redispatch)
    return true
  }

  resolve(receipt: SubmissionUpdate, info: AgentEngineInfo, read: () => Promise<Skills>): Promise<SubmissionUpdate> {
    const previous = this.cards.get(receipt.id)
    if (previous) return previous
    const card = Promise.resolve().then(async () => {
      let skills: Skills = []
      let error = ''
      if (info.supportsUserCommands) {
        try { skills = await read() }
        catch { error = '\n\nUser commands could not be read for this conversation. Try /help again.' }
      }
      return {
        ...receipt,
        localResponseEngine: info.id,
        localResponseTitle: `${info.name} · Session help`,
        localResponse: sessionHelp(chatCommands(info, skillCommands(skills))) + error,
      }
    })
    this.cards.set(receipt.id, card)
    return card
  }
}
