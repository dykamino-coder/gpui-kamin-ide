import { describe, expect, it } from 'vitest'
import { catchUp, type CatchUpHost } from './catch-up'

function host(sent: Array<[string, ...unknown[]]>, replayed: string[]): CatchUpHost {
  const connection = {
    getViewSnapshot: () => ({ entries: [{ uuid: 'a' }], subagents: [], status: { status: 'watching', replayComplete: true } }),
    replayJsonlToRenderer: ({ to }: { to: (channel: string, ...args: unknown[]) => void }) => {
      replayed.push('replay')
      to('jsonl-entries', 'tab-1', [{ uuid: 'r' }])
    },
  }
  return {
    getTabManager: () => ({
      tabListSnapshot: () => ({ tabs: [{ id: 'tab-1' }], revision: 4, generation: 2 }),
      activeSwitch: () => ({ tabId: 'tab-1', seq: 7, generation: 2 }),
      getConnection: () => connection,
    }) as never,
    catchUpSink: () => (channel: string, ...args: unknown[]) => { sent.push([channel, ...args]) },
    catchUpFrames: () => [{ channel: 'workspace:submission:state', args: ['s'] }],
  }
}

describe('catchUp', () => {
  it('selects receipts before building the snapshot, keeping legacy producers isolated', () => {
    const sent: Array<[string, ...unknown[]]> = []
    const h = host(sent, [])
    const scopes: unknown[] = []
    h.catchUpFrames = scope => {
      scopes.push(scope)
      return [
        { channel: 'session:submission', args: ['a', { id: '1' }] },
        { channel: 'session:submission', args: ['b', { id: '2' }] },
        { channel: 'session:title', args: ['b', 'B'] },
      ]
    }
    catchUp(h, [], { receipts: 'a' })
    catchUp(h, [], { delivery: { shown: 'b' } })
    catchUp(h, [], { delivery: true })
    expect(scopes).toEqual([{ receipts: 'a' }, { shown: 'b' }, undefined])
    expect(sent.map(([, tab]) => tab)).toEqual(['a', 'b', 'b', 'a', 'b', 'b'])
  })

  it('composes the browser page sync in one order: bracket, list, window, delivery', () => {
    const sent: Array<[string, ...unknown[]]> = []
    catchUp(host(sent, []), [{}], { bracket: { recovery: null }, delivery: true, transcript: { tabId: 'tab-1', source: 'window' } })
    expect(sent.map(([channel]) => channel)).toEqual(['workspace:snapshot-start', 'tab:list-changed', 'jsonl-status',
      'jsonl-entries', 'jsonl-status', 'workspace:submission:state', 'workspace:snapshot-end'])
  })

  it('composes a revealed KaminIDE view: list, the last switch, the replay, then delivery', () => {
    const sent: Array<[string, ...unknown[]]> = []
    const replayed: string[] = []
    catchUp(host(sent, replayed), [{}], { list: true, switched: true, delivery: true, transcript: { tabId: 'tab-1', source: 'replay' } })
    expect(replayed).toEqual(['replay'])
    expect(sent).toEqual([['tab:list-changed', [{ id: 'tab-1' }], 4, 2], ['tab:switched', 'tab-1', 7, 2],
      ['jsonl-entries', 'tab-1', [{ uuid: 'r' }]], ['workspace:submission:state', 's']])
  })
})
