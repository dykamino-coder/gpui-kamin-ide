// Which answer of the model is a compaction's summary, by the CLI's own word.
// Its module reports PreCompact before the summary is requested and PostCompact
// after it (cli-mod/hooks/transport.js). The request itself can look like any
// other: since Claude Code 2.1.354 a compaction may keep the chat's system
// prompt to reuse its cache, and the summary then streamed into the chat.
const MAIN = ''

export class CompactionWindow {
  private readonly agents = new Set<string>()

  report(agentId: unknown, open: unknown): void {
    const agent = typeof agentId === 'string' ? agentId.slice(0, 256) : MAIN
    if (open === true && this.agents.size < 256) this.agents.add(agent)
    else this.agents.delete(agent)
  }

  covers(agentId: string | undefined): boolean {
    return this.agents.has(agentId ?? MAIN)
  }

  /** The model answered: what the agent asks next is a turn again, also when
   *  the compaction failed and the CLI reports no end of it. */
  answered(agentId: string | undefined): void {
    this.agents.delete(agentId ?? MAIN)
  }

  /** The turn is over or the module is gone. */
  close(): void {
    this.agents.clear()
  }
}
