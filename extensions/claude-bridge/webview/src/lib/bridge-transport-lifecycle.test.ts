import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'
import { MAX_PENDING_INVOKES } from '@kamin/bridge-contracts/invoke-policy'

afterEach(() => vi.useRealTimers())
it.each([-3_600_000, 3_600_000])('keeps the machine budget across a wall-clock jump of %s ms and human waiting', async jump => {
  vi.useFakeTimers()
  let receive!: (frame: unknown) => void
  const posted: any[] = []
  const transport = createBridgeTransport({ postMessage: frame => { posted.push(frame) }, getState: () => undefined,
    setState: () => {}, onHostMessage: cb => { receive = cb; return () => {} } }, { addEventListener() {} } as any)
  let outcome = ''
  const pending = transport.inv('future:arbitrary-human-choice').catch(error => { outcome = error.message })
  await vi.advanceTimersByTimeAsync(120_000)
  vi.setSystemTime(Date.now() + jump)
  const state = (waiting: boolean, generation = transport.generation) => receive({ kind: 'invoke-human-wait', id: 1, generation, waiting })
  state(true)
  await vi.advanceTimersByTimeAsync(900_000)
  expect(outcome).toBe('')
  state(false, 'retired-document')
  await vi.advanceTimersByTimeAsync(900_000)
  expect(outcome).toBe('')
  state(false)
  await vi.advanceTimersByTimeAsync(179_999)
  expect(outcome).toBe('')
  await vi.advanceTimersByTimeAsync(1)
  await pending
  expect(outcome).toMatch(/outcome.*unknown/i)
  expect(posted).toContainEqual({ kind: 'invoke-release', generation: transport.generation, id: 1 })
})
it('fences reused reply IDs on both ports and finitely settles bounded document work without replay', async () => {
  vi.useFakeTimers()
  for (const privatePort of [false, true]) {
    const posted: any[] = []
    const listeners = new Map<string, Function>()
    let receive: (frame: any) => void = frame => listeners.get('message')?.({ data: frame })
    let disconnect: () => void = () => {}
    const transport = createBridgeTransport({
      postMessage: frame => { posted.push(frame) }, getState: () => undefined, setState: () => {},
      ...(privatePort ? { onHostMessage: (cb: typeof receive) => { receive = cb; return () => {} } } : {}),
      onDisconnect: cb => { disconnect = cb; return () => {} },
    }, { addEventListener: (name: string, cb: any) => { listeners.set(name, cb) } } as any)
    let settled = false
    const promise = transport.inv('mutation').then(value => { settled = true; return value })
    receive({ kind: 'invoke-reply', id: 1, generation: 'old-document', ok: true, result: 'stale' })
    receive({ kind: 'invoke-reply', id: 1, ok: true, result: 'unscoped' })
    await Promise.resolve()
    expect(settled).toBe(false)
    receive({ kind: 'invoke-reply', id: 1, generation: transport.generation, ok: true, result: 'current' })
    expect(await promise).toBe('current')
    const pending = Array.from({ length: MAX_PENDING_INVOKES }, () => transport.inv('mutation').catch(e => e.message))
    await expect(transport.inv('mutation')).rejects.toThrow(/too many requests/i)
    await vi.advanceTimersByTimeAsync(300_000)
    expect((await Promise.all(pending)).every(reason => /outcome.*unknown/i.test(String(reason)))).toBe(true)
    const disconnected = transport.inv('mutation').catch(e => e.message)
    disconnect()
    expect(await disconnected).toMatch(/outcome.*unknown/i)
    const callback = vi.fn()
    transport.sub('changed', callback)
    listeners.get('pagehide')!({ persisted: true })
    const resumed = transport.inv('read')
    const request = posted.filter(f => f.kind === 'invoke').at(-1)
    receive({ kind: 'invoke-reply', id: request.id, generation: transport.generation, ok: true, result: 'resumed' })
    await expect(resumed).resolves.toBe('resumed')
    transport.snd('notify')
    receive({ kind: 'event', channel: 'changed' })
    expect(callback).toHaveBeenCalledOnce()
    const retired = transport.inv('mutation').catch(e => e.message)
    listeners.get('pagehide')!({})
    expect(await retired).toMatch(/outcome.*unknown/i)
    await expect(transport.inv('mutation')).rejects.toThrow(/page was closed/i)
    expect(() => transport.snd('notify')).toThrow(/page was closed/i)
    const total = posted.length
    receive({ kind: 'event', channel: 'changed' })
    receive({ kind: 'invoke-reply', id: request.id, generation: transport.generation, ok: true })
    listeners.get('pagehide')!({})
    expect(callback).toHaveBeenCalledOnce()
    expect(posted).toHaveLength(total)
    expect(posted.filter(f => f.kind === 'send')).toHaveLength(1)
    expect(posted.filter(f => f.kind === 'invoke')).toHaveLength(MAX_PENDING_INVOKES + 4)
  }
})
