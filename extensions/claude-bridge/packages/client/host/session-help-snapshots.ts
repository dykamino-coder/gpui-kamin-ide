import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import type { AgentEngineInfo } from '../session/engine-description.js'

/** The help text of one engine with the conversation's user commands. */
export type HelpCard<Skills> = (info: AgentEngineInfo, skills: Skills) => string

/** A help card is a result of one invocation, never a view of the current engine.
 * Keep the resolved result in the host across renderer reloads and reconnects.
 * New IDs read the conversation's current project; duplicates share that read. */
export class SessionHelpSnapshots<Skills extends readonly unknown[]> {
  private cards = new Map<string, Promise<SubmissionUpdate>>()

  constructor(private readonly card: HelpCard<Skills>) {}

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
      let skills = [] as unknown as Skills
      let error = ''
      if (info.supportsUserCommands) {
        try { skills = await read() }
        catch { error = '\n\nUser commands could not be read for this conversation. Try /help again.' }
      }
      return {
        ...receipt,
        localResponseEngine: info.id,
        localResponseTitle: `${info.name} · Session help`,
        localResponse: this.card(info, skills) + error,
      }
    })
    this.cards.set(receipt.id, card)
    return card
  }
}