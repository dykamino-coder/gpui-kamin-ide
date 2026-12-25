import { describe, expect, it, vi } from 'vitest'
import { JsonlBatcher } from '@kamin/bridge-client/host'

// A tab that is not shown keeps its transcript in the cache only; the batcher
// remembers that it withheld entries so a return to the tab can catch the view up.
describe('a muted tab that missed entries', () => {
  it('records that entries were withheld while muted, once', () => {
    const send = vi.fn()
    const batcher = new JsonlBatcher({ webContents: { send } } as any, 'tab')
    batcher.setMuted(true)
    batcher.queueMain([])
    expect(batcher.takeWithheld()).toBe(false)
    batcher.queueMain([{ uuid: 'a' }])
    batcher.queueSubagent('key', 'agent', 'id', [{ uuid: 'b' }])
    expect(send).not.toHaveBeenCalled()
    expect(batcher.takeWithheld()).toBe(true)
    expect(batcher.takeWithheld()).toBe(false)
  })
})