import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OUTPUT_FLOW_HIGH, OUTPUT_FLOW_LOW, OutputFlow } from './terminal-output-flow'

describe('console output flow', () => {
  let buffered = 0
  let writable: (() => void) | undefined
  const port = {
    buffered: () => buffered,
    pause: vi.fn(),
    resume: vi.fn(),
    onWritable: (listener: () => void) => {
      writable = listener
      return () => {
        writable = undefined
      }
    },
  }
  beforeEach(() => {
    vi.useFakeTimers()
    buffered = 0
    writable = undefined
    port.pause.mockClear()
    port.resume.mockClear()
  })
  afterEach(() => vi.useRealTimers())

  it('pauses the CLI while the socket holds too much and resumes when it drains', () => {
    const flow = new OutputFlow(port)
    buffered = OUTPUT_FLOW_HIGH + 1
    flow.noteSent(1000)
    expect(port.pause).toHaveBeenCalledTimes(1)
    flow.noteSent(1000)
    expect(port.pause).toHaveBeenCalledTimes(1)
    buffered = OUTPUT_FLOW_LOW + 1
    vi.advanceTimersByTime(60_000)
    writable?.()
    expect(port.resume).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    buffered = OUTPUT_FLOW_LOW
    writable?.()
    expect(port.resume).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    expect(writable).toBeUndefined()
  })

  it('pauses while the page has not drawn what was sent, though the socket is empty', () => {
    const flow = new OutputFlow(port)
    flow.noteSent(1000)
    flow.noteTaken(1000)
    flow.noteSent(OUTPUT_FLOW_HIGH + 1)
    expect(port.pause).toHaveBeenCalledTimes(1)
    flow.noteTaken(1000 + OUTPUT_FLOW_HIGH + 1 - OUTPUT_FLOW_LOW - 1)
    expect(port.resume).not.toHaveBeenCalled()
    flow.noteTaken(1000 + OUTPUT_FLOW_HIGH + 1 - OUTPUT_FLOW_LOW)
    expect(port.resume).toHaveBeenCalledTimes(1)
  })

  it('never pauses on sent output alone for a page that reports nothing', () => {
    const flow = new OutputFlow(port)
    flow.noteSent(10 * OUTPUT_FLOW_HIGH)
    expect(port.pause).not.toHaveBeenCalled()
  })

  it('ignores a report that is not a growing count and one beyond what was sent', () => {
    const flow = new OutputFlow(port)
    flow.noteSent(OUTPUT_FLOW_HIGH + 10)
    flow.noteTaken('all')
    flow.noteTaken(-5)
    expect(port.pause).not.toHaveBeenCalled()
    flow.noteTaken(1)
    expect(port.pause).toHaveBeenCalledTimes(1)
    flow.noteTaken(Number.MAX_SAFE_INTEGER)
    expect(port.resume).toHaveBeenCalledTimes(1)
    flow.noteSent(OUTPUT_FLOW_HIGH + 1)
    expect(port.pause).toHaveBeenCalledTimes(2)
  })

  it('stops looking at the socket once the console is gone', () => {
    const flow = new OutputFlow(port)
    buffered = OUTPUT_FLOW_HIGH + 1
    flow.noteSent(1)
    flow.dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(writable).toBeUndefined()
    expect(port.resume).not.toHaveBeenCalled()
  })
})
