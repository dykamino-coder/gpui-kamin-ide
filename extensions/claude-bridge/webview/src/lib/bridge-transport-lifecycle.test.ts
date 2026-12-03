import { afterEach, expect, it, vi } from 'vitest'
import { createBridgeTransport } from '../../../browser-client/src/transport'
import { MAX_PENDING_INVOKES } from '../../../browser-client/src/invoke-policy'

afterEach(() => vi.useRealTimers())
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
    await expect(transport.inv('mutation')).rejects.toThrow(/capacity|limit/i)
    await vi.advanceTimersByTimeAsync(300_000)
    expect((await Promise.all(pending)).every(reason => /outcome.*unknown/i.test(String(reason)))).toBe(true)
    const disconnected = transport.inv('mutation').catch(e => e.message)
    disconnect()
    expect(await disconnected).toMatch(/outcome.*unknown/i)
    const retired = transport.inv('mutation').catch(e => e.message)
    listeners.get('pagehide')!({})
    expect(await retired).toMatch(/outcome.*unknown/i)
    await expect(transport.inv('mutation')).rejects.toThrow(/document/i)
    expect(posted.filter(f => f.kind === 'invoke')).toHaveLength(MAX_PENDING_INVOKES + 3)
  }
})
