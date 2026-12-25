import { describe, expect, it } from 'vitest'
import { AGENT_RETENTION } from '../../../transcript.js'
import { boundAgentTranscript, boundAgentTranscripts, type AgentTranscript } from '../../../view/agents/agent-transcripts.js'

describe('the budget of recent agent transcripts', () => {
  it('bounds oversized payloads and total bytes without truncating a record', () => {
    const states: AgentTranscript[] = []
    for (let i = 0; i < 20; i++) {
      const state = { entries: [{ uuid: String(i), text: 'x'.repeat(3 * 1024 * 1024) }] }
      boundAgentTranscript(state)
      states.push(state)
    }
    const map = boundAgentTranscripts(new Map(states.map((state, i) => [String(i), state])))
    expect([...map.values()].reduce((sum, state) => sum + (state.retainedBytes ?? 0), 0)).toBeLessThanOrEqual(AGENT_RETENTION.totalBytes)
    const huge: AgentTranscript = { entries: [{ uuid: 'huge', text: 'x'.repeat(AGENT_RETENTION.slotBytes) }, { uuid: 'small' }] }
    boundAgentTranscript(huge)
    expect(huge.entries).toEqual([{ uuid: 'small' }])
    expect(huge.seen?.size).toBe(1)
  })
})
