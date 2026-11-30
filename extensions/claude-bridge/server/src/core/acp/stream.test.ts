import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { closeStarted, startFake, textOf } from './acp-test-support'

// A full collection before each heap sample, so growth means retention, not
// garbage the collector has not reached yet.
v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void

afterEach(closeStarted)

describe('ACP stream framing', () => {
  it('survives torn frames, glued frames, a split UTF-8 character, stdout garbage and stderr noise', async () => {
    const protocolErrors: string[] = []
    const { agent, events } = await startFake({}, { onProtocolError: (error) => protocolErrors.push(error.message) })
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: 'torn' }])).resolves.toBe('end_turn')
    expect(textOf(events)).toBe('héllo world torn ok')
    expect(protocolErrors).toEqual(['unparseable line (16 chars)'])
    // stderr is a separate pipe: its bytes may land after the turn's answer.
    await expect.poll(() => agent.stderrTail()).toContain('{"not":"a frame"}')
  })

  it('fails the turn, not the server, when the agent dies mid-frame', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: 'crash' }])).rejects.toThrow(/closed/)
    await expect.poll(() => agent.exited?.code).toBe(3)
    expect(events.filter((event) => event.kind === 'agent.exited')).toHaveLength(1)
    expect(events.some((event) => event.kind === 'message')).toBe(false)
  })

  it('carries a large stream at a steady memory footprint', async () => {
    const total = 200_000
    const { agent } = await startFake({}, {}, false)
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    let count = 0
    let chars = 0
    const heap: number[] = []
    agent.onEvent((event) => {
      if (event.kind !== 'message' || event.content.type !== 'text') return
      count++
      chars += event.content.text.length
      if (count % 25_000 === 0) {
        gc()
        heap.push(process.memoryUsage().heapUsed)
      }
    })
    const started = performance.now()
    await expect(agent.prompt(sessionId, [{ type: 'text', text: `stream ${total} 64` }])).resolves.toBe('end_turn')
    const seconds = (performance.now() - started) / 1000
    expect(count).toBe(total)
    expect(chars).toBe(total * 64)
    // Events are not retained: after a full GC, heap at the first eighth vs
    // the end of the stream is flat, far below the ~30 MB the stream carried.
    const growthMb = (Math.max(...heap) - heap[0]!) / 2 ** 20
    console.log(
      `ACP stream: ${total} events in ${seconds.toFixed(2)} s = ${Math.round(total / seconds)} events/s; ` +
        `heap samples MB ${heap.map((h) => (h / 2 ** 20).toFixed(1)).join(' ')}; growth ${growthMb.toFixed(1)} MB`,
    )
    expect(growthMb).toBeLessThan(4)
  }, 60_000)
})
