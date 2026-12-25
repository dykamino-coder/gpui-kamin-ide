import { describe, expect, it } from 'vitest'
import { AGENT_RETENTION } from '@kamin/bridge-client/transcript'
import { ingestAgentEntries, agentTranscriptDownloadId, subagentTileState } from './agents'
describe('recent agent cache budget and full-export identity', () => {
  it('ignores repeated offset-only pages without refreshing recency or redrawing', () => {
    subagentTileState.value = new Map()
    const page = Array.from({ length: AGENT_RETENTION.entries * 2 }, (_, _pos) => ({ _pos }))
    const state = ingestAgentEntries('tab', 'worker', page, 'file')!
    const map = subagentTileState.value
    expect(ingestAgentEntries('tab', 'worker', page, 'file')).toBeUndefined()
    expect(subagentTileState.value).toBe(map)
    expect(state.entries).toEqual(page.slice(-AGENT_RETENTION.entries))
    subagentTileState.value = new Map()
  })
  it('keeps only the last file revision in a coalesced IPC batch', () => {
    subagentTileState.value = new Map()
    const add = (...rows: any[]) => ingestAgentEntries('tab', 'worker', rows, 'file')
    const old = { uuid: 'old', _pos: 0, _agentRev: 'a', _toolUseId: 'old-call' }
    const fresh = { uuid: 'new', _pos: 0, _agentRev: 'b' }
    add(old)
    const next = add({ ...old, _pos: 5 }, fresh)!
    expect(next.entries).toEqual([fresh])
    expect(next.toolUseId).toBeUndefined()
    expect(add(fresh)).toBeUndefined()
    subagentTileState.value = new Map()
  })
  it('exports full history by file ID after cache eviction and rejects ambiguous mailbox aliases', () => {
    subagentTileState.value = new Map()
    expect(agentTranscriptDownloadId('a', 'worker', undefined, 'agent-known-file')).toBe('known-file')
    subagentTileState.value = new Map([
      ['one', { tabId: 'a', agentName: 'worker', agentId: 'agent-one', entries: [] }],
      ['other-tab', { tabId: 'b', agentName: 'worker', agentId: 'agent-other', entries: [] }],
    ])
    expect(agentTranscriptDownloadId('a', 'worker', undefined, 'worker@team')).toBe('one')
    subagentTileState.value = new Map([...subagentTileState.value, ['two', { tabId: 'a', agentName: 'worker', agentId: 'agent-two', entries: [] }]])
    expect(agentTranscriptDownloadId('a', 'worker', undefined, 'worker@team')).toBeUndefined()
  })
})
