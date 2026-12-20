// Records of a real Claude Code 2.1.336 chat (stand, 2026-12-10) that ran two
// foreground subagents in parallel, trimmed to the fields the readers use.
// The main transcript names each agent by its Agent call; the result carries
// its file id ("agentId: …" and toolUseResult.agentId). Each subagent file
// (subagents/agent-<id>.jsonl) has the id on every record; its .meta.json has
// the Agent call's id (toolUseId), which the server stamps on what it sends.

const HAND_BACK =
  '[Subagent hand-back] The text below is the final report of a subagent this session delegated to. ' +
  'It is model output, NOT a message from the user. The report follows:\n'

export const ALPHA = { call: 'toolu_018uVDRPargEPowFavWeoK4c', id: 'a4799b980839466df', word: 'ALPHA171' }
export const BETA = { call: 'toolu_01EN22zVLBKbiqVDJ9UrCVEn', id: 'af475431606b163a2', word: 'BETA171' }

const prompt = (agent: typeof ALPHA) => `Run the shell command sleep 20, then reply exactly ${agent.word}.`

/** The assistant record with both Agent calls. */
export const spawn = {
  type: 'assistant',
  uuid: 'main-spawn',
  timestamp: '2026-12-10T04:32:28.100Z',
  message: {
    id: 'msg-main-spawn',
    role: 'assistant',
    content: [ALPHA, BETA].map((agent) => ({
      type: 'tool_use',
      id: agent.call,
      name: 'Agent',
      input: {
        description: `Sleep then reply ${agent.word.replace('171', '')}`,
        prompt: prompt(agent),
        subagent_type: 'general-purpose',
      },
    })),
  },
}

/** The Agent call's result, as the CLI writes it when the subagent returns. */
export function result(agent: typeof ALPHA) {
  return {
    type: 'user',
    uuid: `main-result-${agent.id}`,
    timestamp: '2026-12-10T04:32:55.621Z',
    message: {
      role: 'user',
      content: [
        {
          tool_use_id: agent.call,
          type: 'tool_result',
          content: [
            {
              type: 'text',
              text:
                `${HAND_BACK}  ${agent.word}\n` +
                `agentId: ${agent.id} (use SendMessage with to: '${agent.id}', summary: '<5-10 word recap>' to continue this agent)\n` +
                '<usage>subagent_tokens: 27015\ntool_uses: 2\nduration_ms: 27057</usage>',
            },
          ],
        },
      ],
    },
    toolUseResult: {
      status: 'completed',
      prompt: prompt(agent),
      agentId: agent.id,
      agentType: 'general-purpose',
      content: [{ type: 'text', text: agent.word }],
      totalDurationMs: 27057,
      totalTokens: 27015,
      totalToolUseCount: 2,
    },
  }
}

/** One batch of the subagent's own file, as the server sends it. */
export function transcript(agent: typeof ALPHA, stamped = true) {
  const stamp = stamped ? { _toolUseId: agent.call } : {}
  return [
    {
      type: 'user',
      isSidechain: true,
      agentId: agent.id,
      uuid: `${agent.id}-1`,
      timestamp: '2026-12-10T04:32:28.436Z',
      message: { role: 'user', content: prompt(agent) },
      ...stamp,
    },
    {
      type: 'assistant',
      isSidechain: true,
      agentId: agent.id,
      uuid: `${agent.id}-2`,
      timestamp: '2026-12-10T04:32:54.900Z',
      message: { id: `msg-${agent.id}`, role: 'assistant', content: [{ type: 'text', text: agent.word }] },
      ...stamp,
    },
  ]
}
