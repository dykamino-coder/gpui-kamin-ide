import { describe, expect, it, vi } from 'vitest'
const ipc = vi.hoisted(() => ({ invokeHandler: vi.fn(), hasHandler: vi.fn(() => true) }))
vi.mock('vscode', () => ({}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: ipc }))
vi.mock('@kamin/bridge-host/main/tab-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/config/store', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sessions', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/config', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/tabs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/skills-agents', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/hooks', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/logs', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/mcp', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/plugins', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/marketplaces', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-monitors', () => ({}))
vi.mock('@kamin/bridge-host/main/plugin-lsp', () => ({}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({}))
vi.mock('@kamin/bridge-host/main/error-log', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/tools/ui-tools', () => ({}))
vi.mock('@kamin/bridge-host/main/notifications/toast-window', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/manager', () => ({}))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({}))
vi.mock('@kamin/bridge-host/main/hooks/emit-bridge-event', () => ({}))
vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({}))
vi.mock('@kamin/bridge-host/core-ipc', () => ({}))
vi.mock('@kamin/bridge-host/main/ipc/sync', () => ({}))
vi.mock('@kamin/bridge-host/incident-diagnostics', () => ({}))

import { BridgeHost } from './bridge-host'
import { InvokeDiagnostics, type SafeInvokeBoundary } from '@kamin/bridge-host/invoke-diagnostics'
import { DeferredReplies, MAX_DEFERRED_REPLIES_PER_VIEW } from '@kamin/bridge-host/deferred-replies'

function actualRouter(postMessage: (frame: any) => Promise<boolean>) {
  const records: SafeInvokeBoundary[] = []
  const source = { postMessage }
  const observer = new InvokeDiagnostics<object>(event => records.push(event))
  observer.attach(source)
  // Exercise the actual router method; constructor's service/network startup is
  // intentionally outside this inert fixture and never touches an owner profile.
  const host = Object.assign(Object.create(BridgeHost.prototype), { event: { sender: {} }, invokeDiagnostics: observer, deferredReplies: new DeferredReplies<object>() })
  return { host, source, records, observer }
}
describe('BR-24 actual BridgeHost.onMessage route', () => {
  it.each([false, true])('retries current human phase after a late delivery accepted=%s without reordering', async accepted => {
    const frames: any[] = []
    let finishDelivery!: (accepted: boolean) => void
    let first = true
    const f = actualRouter(async frame => {
      frames.push(frame)
      if (frame.kind === 'invoke-human-wait' && first) {
        first = false
        return new Promise<boolean>(resolve => { finishDelivery = resolve })
      }
      return true
    })
    let finishInvoke!: (value: string) => void
    ipc.invokeHandler.mockImplementationOnce(() => new Promise<string>(resolve => { finishInvoke = resolve }))
    const call = f.host.onMessage({ kind: 'invoke', id: 1, channel: 'future:choice', generation: 'doc' }, f.source)
    const waiting = f.host.onMessage({ kind: 'invoke-human-wait', id: 1, generation: 'doc', waiting: true }, f.source)
    const answered = f.host.onMessage({ kind: 'invoke-human-wait', id: 1, generation: 'doc', waiting: false }, f.source)
    expect(frames.filter(frame => frame.kind === 'invoke-human-wait')).toHaveLength(1)
    finishDelivery(accepted)
    await Promise.all([waiting, answered])
    await f.host.flushDeferredReplies(f.source)
    expect(frames.filter(frame => frame.kind === 'invoke-human-wait').map(frame => frame.waiting)).toEqual([true, false])
    finishInvoke('done'); await call
    await f.host.onMessage({ kind: 'invoke-human-wait', id: 1, generation: 'doc', waiting: true }, f.source)
    await f.host.flushDeferredReplies(f.source)
    expect(frames.filter(frame => frame.kind === 'invoke-human-wait')).toHaveLength(2)
  })

  it('retains a refused phase until the next view delivery', async () => {
    const frames: any[] = []
    let visible = false
    const f = actualRouter(async frame => { frames.push(frame); return visible })
    let finish!: (value: string) => void
    ipc.invokeHandler.mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve }))
    const call = f.host.onMessage({ kind: 'invoke', id: 1, channel: 'future:choice', generation: 'doc' }, f.source)
    await f.host.onMessage({ kind: 'invoke-human-wait', id: 1, generation: 'doc', waiting: true }, f.source)
    visible = true
    await f.host.flushDeferredReplies(f.source)
    expect(frames.filter(frame => frame.waiting === true)).toHaveLength(2)
    finish('done'); await call
  })

  it('charges arbitrary future channels only for machine time, including I/O after a human answer', async () => {
    vi.useFakeTimers()
    try {
      const frames: any[] = []
      const f = actualRouter(async frame => { frames.push(frame); return true })
      const resolves: Array<(value: string) => void> = []
      ipc.hasHandler.mockReturnValue(true)
      ipc.invokeHandler.mockImplementation(() => new Promise<string>(resolve => resolves.push(resolve)))
      const calls = [1, 2].map(id => f.host.onMessage({ kind: 'invoke', id, channel: 'future:human-choice', generation: 'doc' }, f.source))
      await vi.advanceTimersByTimeAsync(120_000)
      for (const id of [1, 2]) await f.host.onMessage({ kind: 'invoke-human-wait', id, generation: 'doc', waiting: true }, f.source)
      await vi.advanceTimersByTimeAsync(900_000)
      expect(frames.filter(frame => frame.waiting === true)).toHaveLength(2)
      for (const id of [1, 2]) await f.host.onMessage({ kind: 'invoke-human-wait', id, generation: 'doc', waiting: false }, f.source)
      resolves[0]('answered'); await calls[0]
      expect(frames).toContainEqual(expect.objectContaining({ id: 1, result: 'answered' }))
      await vi.advanceTimersByTimeAsync(185_001)
      resolves[1]('late I/O'); await calls[1]
      expect(frames.some(frame => frame.result === 'late I/O')).toBe(false)
    } finally { vi.useRealTimers() }
  })
  it('never lets a late retired generation replace the current document', async () => {
    const frames: any[] = []
    const f = actualRouter(async frame => { frames.push(frame); return true })
    ipc.hasHandler.mockReturnValue(true)
    ipc.invokeHandler.mockResolvedValue('old')
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'get-config', generation: 'old' }, f.source)
    let resolve!: (value: string) => void
    ipc.invokeHandler.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const current = f.host.onMessage({ kind: 'invoke', id: 1, channel: 'get-config', generation: 'current' }, f.source)
    const count = ipc.invokeHandler.mock.calls.length
    await f.host.onMessage({ kind: 'invoke-diagnostic', stage: 'renderer-sent', generation: 'old', id: 2 }, f.source)
    await f.host.onMessage({ kind: 'invoke', id: 2, channel: 'get-config', generation: 'old' }, f.source)
    expect(ipc.invokeHandler.mock.calls.length).toBe(count)
    resolve('current-result'); await current
    expect(frames).toContainEqual(expect.objectContaining({ generation: 'current', id: 1, result: 'current-result' }))
    await f.host.onMessage({ kind: 'invoke-diagnostic', stage: 'renderer-ended', generation: 'current' }, f.source)
    await f.host.onMessage({ kind: 'invoke', id: 2, channel: 'get-config', generation: 'current' }, f.source)
    expect(ipc.invokeHandler.mock.calls.length).toBe(count)
  })

  it('reclaims abandoned running and deferred reservations without cancelling completed mutations', async () => {
    const frames: any[] = []
    const f = actualRouter(async frame => { frames.push(frame); return false })
    ipc.hasHandler.mockReturnValue(true)
    const resolves: Array<(value: string) => void> = []
    ipc.invokeHandler.mockImplementation(() => new Promise<string>(resolve => resolves.push(resolve)))
    const running = Array.from({ length: MAX_DEFERRED_REPLIES_PER_VIEW }, (_, i) => f.host.onMessage({ kind: 'invoke', id: i + 1, channel: 'mutation', generation: 'doc' }, f.source))
    resolves[0]('completed'); await running[0]
    for (const id of [1, 2]) await f.host.onMessage({ kind: 'invoke-release', generation: 'doc', id }, f.source)
    const extra = f.host.onMessage({ kind: 'invoke', id: MAX_DEFERRED_REPLIES_PER_VIEW + 1, channel: 'mutation', generation: 'doc' }, f.source)
    expect(resolves).toHaveLength(MAX_DEFERRED_REPLIES_PER_VIEW + 1)
    for (const resolve of resolves.slice(1)) resolve('late')
    await Promise.all([...running, extra])
    const sent = frames.length
    await f.host.flushDeferredReplies(f.source)
    expect(frames.slice(sent).some(frame => frame.id === 1 || frame.id === 2)).toBe(false)
  })

  it('bounds deferred response bytes and returns a delivery error for oversized results', async () => {
    let visible = false
    const frames: any[] = []
    const f = actualRouter(async frame => { if (!visible) return false; frames.push(frame); return true })
    ipc.hasHandler.mockReturnValue(true)
    ipc.invokeHandler.mockResolvedValue('x'.repeat(9 * 1024 * 1024))
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'large-result', generation: 'doc' }, f.source)
    visible = true
    await f.host.flushDeferredReplies(f.source)
    expect(frames[0]).toMatchObject({ ok: false, errorCode: 'REPLY_CAPACITY' })
    expect(JSON.stringify(frames).length).toBeLessThan(1024)
  })
  it('rejects absent capabilities instead of fabricating success', async () => {
    const frames: any[] = []
    const f = actualRouter(async frame => { frames.push(frame); return true })
    ipc.hasHandler.mockReturnValue(false)
    ipc.invokeHandler.mockRejectedValue(new Error('No handler'))
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'synthetic:absent', generation: 'doc' }, f.source)
    expect(frames[0]).toMatchObject({ ok: false, errorCode: 'UNSUPPORTED_CHANNEL' })
  })
  it('reserves capacity before execution and retires both deferred and running old-document replies', async () => {
    let visible = false
    const frames: any[] = []
    const f = actualRouter(async frame => { frames.push(frame); return visible })
    const releases: Array<(value: string) => void> = []
    ipc.hasHandler.mockReturnValue(true)
    ipc.invokeHandler.mockImplementation(() => new Promise<string>(resolve => releases.push(resolve)))
    const running = Array.from({ length: MAX_DEFERRED_REPLIES_PER_VIEW }, (_, i) => f.host.onMessage({ kind: 'invoke', id: i + 1, channel: 'mutation', generation: 'old' }, f.source))
    const rejected = f.host.onMessage({ kind: 'invoke', id: MAX_DEFERRED_REPLIES_PER_VIEW + 1, channel: 'mutation', generation: 'old' }, f.source)
    expect(releases).toHaveLength(MAX_DEFERRED_REPLIES_PER_VIEW)
    await rejected
    expect(frames.at(-1)).toMatchObject({ ok: false, errorCode: 'INVOKE_CAPACITY' })
    releases[0]('deferred'); await running[0]
    await f.host.onMessage({ kind: 'invoke-diagnostic', stage: 'renderer-sent', generation: 'new', id: 1, channel: 'mutation' }, f.source)
    for (const resolve of releases.slice(1)) resolve('late')
    await Promise.all(running)
    visible = true
    const before = frames.length
    await f.host.flushDeferredReplies(f.source)
    expect(frames).toHaveLength(before)
  })
  it('records a successful store mutation and one false reply send, without repeating mutation', async () => {
    const frames: any[] = []
    const f = actualRouter(async frame => { frames.push(frame); return false })
    let writes = 0
    ipc.invokeHandler.mockImplementation(async () => { writes++; return { privateResult: 'synthetic-result' } })
    ipc.hasHandler.mockReturnValue(true)
    await f.host.onMessage({ kind: 'invoke', id: 7, channel: 'hooks:set-plugin-approval', generation: 'synthetic-doc', args: ['synthetic-private-argument'] }, f.source)
    expect(writes).toBe(1)
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ kind: 'invoke-reply', id: 7, generation: 'synthetic-doc', ok: true })
    expect(f.records.map(record => record.stage)).toEqual(['host-received', 'handler-resolved', 'reply-false', 'reply-deferred'])
    expect(JSON.stringify(f.records)).not.toContain('synthetic-')
  })
  it('holds a reply a hidden view refused and sends it once, in order, when the view is shown', async () => {
    let hidden = true
    const frames: any[] = []
    const f = actualRouter(async frame => { if (hidden) return false; frames.push(frame); return true })
    let writes = 0
    ipc.invokeHandler.mockImplementation(async () => { writes++; return 'synthetic-result' })
    ipc.hasHandler.mockReturnValue(true)
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'get-config', generation: 'doc' }, f.source)
    await f.host.onMessage({ kind: 'invoke', id: 2, channel: 'tab:list', generation: 'doc' }, f.source)
    expect(frames).toHaveLength(0)
    hidden = false
    await f.host.flushDeferredReplies(f.source)
    expect(frames.map(frame => frame.id)).toEqual([1, 2])
    expect(frames[0]).toMatchObject({ kind: 'invoke-reply', generation: 'doc', ok: true, result: 'synthetic-result' })
    expect(writes).toBe(2)
    // Nothing is left held: a second reveal sends nothing more.
    await f.host.flushDeferredReplies(f.source)
    expect(frames).toHaveLength(2)
    expect(f.records.map(record => record.stage).filter(stage => stage.startsWith('reply-')))
      .toEqual(['reply-false', 'reply-deferred', 'reply-false', 'reply-deferred', 'reply-flushed', 'reply-flushed'])
  })
  it('keeps a held reply for the next reveal when the view refuses it again', async () => {
    let open = false
    const frames: any[] = []
    const f = actualRouter(async frame => { if (!open) return false; frames.push(frame); return true })
    ipc.invokeHandler.mockResolvedValue(null)
    ipc.hasHandler.mockReturnValue(true)
    await f.host.onMessage({ kind: 'invoke', id: 3, channel: 'get-config', generation: 'doc' }, f.source)
    await f.host.flushDeferredReplies(f.source)
    expect(frames).toHaveLength(0)
    open = true
    await f.host.flushDeferredReplies(f.source)
    expect(frames.map(frame => frame.id)).toEqual([3])
    expect(f.records.at(-2)?.stage).toBe('reply-flush-false')
    expect(f.records.at(-1)?.stage).toBe('reply-flushed')
  })
  it('records handler error and rejected reply independently without leaking either error', async () => {
    const f = actualRouter(async () => { throw new Error('private-send-error') })
    ipc.invokeHandler.mockRejectedValueOnce(new Error('private-handler-error'))
    ipc.hasHandler.mockReturnValue(true)
    await f.host.onMessage({ kind: 'invoke', id: 8, channel: 'get-config', generation: 'synthetic-doc' }, f.source)
    expect(f.records.map(record => record.stage)).toEqual(['host-received', 'handler-rejected', 'reply-rejected'])
    expect(JSON.stringify(f.records)).not.toContain('private-')
  })
  it('identifies an unfinished handler and a reply after document replacement through the real route', async () => {
    const f = actualRouter(async () => true)
    let resolve!: (value: unknown) => void
    ipc.invokeHandler.mockImplementationOnce(() => new Promise(r => { resolve = r }))
    const pending = f.host.onMessage({ kind: 'invoke', id: 1, channel: 'get-config', generation: 'old' }, f.source)
    expect(f.records.map(record => record.stage)).toEqual(['host-received'])
    await f.host.onMessage({ kind: 'invoke-diagnostic', id: 1, channel: 'get-config', generation: 'new', stage: 'renderer-sent', args: ['private'] }, f.source)
    resolve('private-result'); await pending
    expect(f.records.map(record => record.stage)).toEqual(['host-received', 'renderer-sent', 'handler-resolved'])
    expect(JSON.stringify(f.records)).not.toContain('private')
  })
  it('a call replayed after a restart still runs once (a draft save must not be lost); a page notice does not', async () => {
    const f = actualRouter(async () => true)
    ipc.invokeHandler.mockClear()
    ipc.invokeHandler.mockResolvedValueOnce('saved')
    await f.host.onMessage({ kind: 'invoke', id: 1, channel: 'workspace:draft:update', generation: 'before-restart', args: [{}], __kaminReplayed: true }, f.source)
    await f.host.onMessage({ kind: 'invoke-diagnostic', id: 1, channel: 'workspace:draft:update', generation: 'before-restart', stage: 'renderer-sent', __kaminReplayed: true }, f.source)
    expect(ipc.invokeHandler).toHaveBeenCalledTimes(1)
    expect(f.records.map(record => record.stage)).not.toContain('renderer-sent')
  })
})
