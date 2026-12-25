import { beforeEach, describe, expect, it } from 'vitest'
import { resetTracesForTests, traceAnswered, traceEnd, traceSent, traceStart } from './mcp-trace'

beforeEach(() => resetTracesForTests())

describe('MCP call trace', () => {
  it('splits a call into server, transport, client and tool time', () => {
    traceStart('r', 1000)
    traceSent('r', 1012)
    traceAnswered('r', { queuedMs: 3, toolMs: 50, totalMs: 55 }, 1090)
    expect(traceEnd('r', 1094)).toEqual({
      serverBeforeMs: 12,
      transportMs: 23,
      clientQueuedMs: 3,
      toolMs: 50,
      clientAfterMs: 2,
      serverAfterMs: 4,
    })
    expect(traceEnd('r')).toBeUndefined()
  })

  it('separates permissions and task checks without counting either twice', () => {
    traceStart('task', 0)
    traceSent('task', 5)
    traceAnswered(
      'task',
      { queuedMs: 1002, permissionWaitMs: 1000, toolMs: 2001, taskHookMs: 2000, totalMs: 3004 },
      3012,
    )
    const phases = traceEnd('task', 3014)!
    expect(phases).toMatchObject({ permissionWaitMs: 1000, clientQueuedMs: 2, taskHookMs: 2000, toolMs: 1 })
    expect(Object.values(phases).reduce((sum, duration) => sum + duration, 0)).toBe(3014)
  })

  it('ignores invalid optional waits without losing valid totals', () => {
    traceStart('bad-waits', 0)
    traceSent('bad-waits', 1)
    traceAnswered('bad-waits', { queuedMs: 3, permissionWaitMs: 4, toolMs: 5, taskHookMs: -1, totalMs: 9 }, 10)
    const phases = traceEnd('bad-waits', 11)!
    expect(phases).toMatchObject({ clientQueuedMs: 3, toolMs: 5 })
    expect(phases).not.toHaveProperty('permissionWaitMs')
    expect(phases).not.toHaveProperty('taskHookMs')
  })

  it('reports nothing for a client host without timing or a malformed one', () => {
    traceStart('old', 0)
    traceSent('old', 1)
    traceAnswered('old', undefined, 5)
    expect(traceEnd('old', 6)).toBeUndefined()
    traceStart('bad', 0)
    traceSent('bad', 1)
    traceAnswered('bad', { queuedMs: -1, toolMs: 'x', totalMs: 2 }, 5)
    expect(traceEnd('bad', 6)).toBeUndefined()
  })

  it('keeps the first send and answer of a retried frame', () => {
    traceStart('r', 0)
    traceSent('r', 10)
    traceSent('r', 1010)
    traceAnswered('r', { queuedMs: 0, toolMs: 5, totalMs: 5 }, 30)
    traceAnswered('r', { queuedMs: 0, toolMs: 5, totalMs: 5 }, 2000)
    expect(traceEnd('r', 31)).toMatchObject({ serverBeforeMs: 10, transportMs: 15, serverAfterMs: 1 })
  })

  it('ignores stamps for calls nobody traces and stays bounded', () => {
    traceSent('none')
    traceAnswered('none', { queuedMs: 0, toolMs: 0, totalMs: 0 })
    expect(traceEnd('none')).toBeUndefined()
    for (let i = 0; i < 2000; i++) traceStart(`t${i}`, i)
    traceSent('t0', 1)
    traceAnswered('t0', { queuedMs: 0, toolMs: 0, totalMs: 0 }, 2)
    expect(traceEnd('t0', 3)).toBeUndefined()
  })
})
