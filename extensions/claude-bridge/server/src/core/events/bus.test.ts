import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../logging', () => ({
  warnLog: vi.fn(),
  infoLog: vi.fn(),
  debugLog: vi.fn(),
  errorLog: vi.fn(),
}))
const logging = await import('../logging')
const { eventBus } = await import('./bus')

afterEach(() => vi.clearAllMocks())

describe('event bus failures are reported (audit H41)', () => {
  it('reports a failing listener and a failing broadcast, and still reaches the others', () => {
    const reached: string[] = []
    const offBad = eventBus.on('health:updated', () => {
      throw new Error('listener broke')
    })
    const offGood = eventBus.on('health:updated', () => reached.push('typed'))
    const offAll = eventBus.on('*', () => reached.push('wildcard'))
    eventBus.setBroadcast(() => {
      throw new Error('socket broke')
    })
    try {
      eventBus.emit('health:updated', {})
    } finally {
      offBad()
      offGood()
      offAll()
      eventBus.setBroadcast(() => {})
    }
    expect(reached).toEqual(['typed', 'wildcard'])
    const warned = vi.mocked(logging.warnLog).mock.calls.map(([msg, data]) => ({ msg, data }))
    expect(warned).toEqual([
      {
        msg: expect.stringContaining('listener'),
        data: expect.objectContaining({ type: 'health:updated', error: expect.stringContaining('listener broke') }),
      },
      {
        msg: expect.stringContaining('broadcast'),
        data: expect.objectContaining({ type: 'health:updated', error: expect.stringContaining('socket broke') }),
      },
    ])
  })
})
