import { createAgentTree, findAgentByName, joinFinishedAgents, partitionAgents, readAgentRecords, takeFinishedAgents, type AgentInfo } from '../../../chat-view.js'

/** The agents of one chat as a program keeps them: the live tree, and the
 *  history of those that finished. */
export class ChatAgents {
  tree = createAgentTree()
  history: AgentInfo[] = []

  read(records: readonly unknown[]): boolean {
    return readAgentRecords(this.tree, records)
  }

  /** The finished ones leave the tree. */
  settle(): void {
    this.history = joinFinishedAgents(this.history, takeFinishedAgents(this.tree).finished)
  }

  panel() {
    return partitionAgents(this.tree, this.history)
  }

  find(name: string): AgentInfo | undefined {
    return findAgentByName(this.tree, name)
  }
}
