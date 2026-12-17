import { beforeEach, describe, expect, it, vi } from 'vitest'

const show = vi.hoisted(() => vi.fn())
vi.mock('vscode', () => ({ window: { showInformationMessage: show } }))

describe('shared notification navigation', () => {
  beforeEach(() => {
    vi.resetModules()
    show.mockReset().mockResolvedValue('Open')
  })

  async function fixture() {
    const toast = await import('./toast-window')
    const activation = await import('@kamin/bridge-host/session-activation')
    const route = vi.fn()
    toast.setToastRouteHandler(route)
    return { ...toast, ...activation, route }
  }
  const finished = { kind: 'finished' as const, tabId: 'finished-tab', title: 'Done', message: 'Ready' }
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve))

  it('routes finished Open to the existing browser chat channel without a native session hook', async () => {
    const f = await fixture()
    f.spawnToast(finished)
    await flush()
    expect(show).toHaveBeenCalledWith('Done — Ready', 'Open')
    expect(f.route).toHaveBeenCalledExactlyOnceWith({ tabId: 'finished-tab' })
  })

  it('preserves native session activation without a duplicate browser route', async () => {
    const f = await fixture()
    const activate = vi.fn()
    f.setSessionActivateHandler(activate)
    f.spawnToast(finished)
    await flush()
    expect(activate).toHaveBeenCalledExactlyOnceWith('finished-tab')
    expect(f.route).not.toHaveBeenCalled()
  })

  it('preserves question routing and its request identity even with native sessions installed', async () => {
    const f = await fixture()
    const activate = vi.fn()
    f.setSessionActivateHandler(activate)
    f.spawnToast({ ...finished, kind: 'question', requestId: 'question-request' })
    await flush()
    expect(f.route).toHaveBeenCalledExactlyOnceWith({ tabId: 'finished-tab', requestId: 'question-request' })
    expect(activate).not.toHaveBeenCalled()
  })

  it('does not navigate a dismissed notification', async () => {
    const f = await fixture()
    show.mockResolvedValue(undefined)
    f.spawnToast(finished)
    await flush()
    expect(f.route).not.toHaveBeenCalled()
  })

  it('shows finished as a self-closing notice when the host has the transient contract (BR-23)', async () => {
    const f = await fixture()
    const transient = vi.fn().mockResolvedValue('Open')
    f.configureTransientNotice(transient)
    f.spawnToast(finished)
    await flush(); await flush()
    expect(transient).toHaveBeenCalledExactlyOnceWith('Done — Ready', { severity: 'info', durationMs: f.FINISHED_TOAST_MS }, 'Open')
    expect(show).not.toHaveBeenCalled()
    expect(f.route).toHaveBeenCalledExactlyOnceWith({ tabId: 'finished-tab' })
  })

  it('keeps a question waiting for the user even with the transient contract', async () => {
    const f = await fixture()
    const transient = vi.fn().mockResolvedValue(undefined)
    f.configureTransientNotice(transient)
    f.spawnToast({ ...finished, kind: 'question', requestId: 'q' })
    await flush()
    expect(transient).not.toHaveBeenCalled()
    expect(show).toHaveBeenCalledWith('Done — Ready', 'Open')
  })

  it.each(['dismiss', 'timeout'])('does not navigate when the transient host resolves %s', async () => {
    const f = await fixture()
    f.configureTransientNotice(vi.fn().mockResolvedValue(undefined))
    f.spawnToast(finished)
    await flush(); await flush()
    expect(f.route).not.toHaveBeenCalled()
  })

  it('keeps a timed webview notice duration on the transient path', async () => {
    const f = await fixture()
    const transient = vi.fn().mockResolvedValue(undefined)
    f.configureTransientNotice(transient)
    f.showTimedNotice('info', 'Anthropic busy', 6000)
    expect(transient).toHaveBeenCalledExactlyOnceWith('Anthropic busy', { severity: 'info', durationMs: 6000 })
  })

  function ownedHost(answer: string | undefined = undefined) {
    let settle: (v: string | undefined) => void = () => {}
    const host = {
      show: vi.fn(() => new Promise<string | undefined>((resolve) => { settle = resolve })),
      close: vi.fn(),
    }
    return { host, settle: () => settle(answer) }
  }

  it('gives every chat notice an owner under its tab', async () => {
    const f = await fixture()
    const { host } = ownedHost()
    f.configureOwnedNotices(host)
    f.spawnToast({ ...finished, kind: 'question', requestId: 'q1' })
    f.spawnToast(finished)
    expect(host.show).toHaveBeenNthCalledWith(1, 'Done — Ready', { severity: 'info', owner: 'tab/finished-tab/question/q1' }, 'Open')
    expect(host.show).toHaveBeenNthCalledWith(2, 'Done — Ready', { severity: 'info', owner: 'tab/finished-tab/finished', durationMs: f.FINISHED_TOAST_MS }, 'Open')
    expect(show).not.toHaveBeenCalled()
  })

  it('closes an answered question through its owner and leaves the others', async () => {
    const f = await fixture()
    const { host } = ownedHost()
    f.configureOwnedNotices(host)
    f.spawnToast({ ...finished, kind: 'question', requestId: 'q1' })
    f.spawnToast({ ...finished, tabId: 'other-tab', kind: 'question', requestId: 'q2' })
    f.closeToastsMatching((o) => o.kind === 'question' && o.requestId === 'q1')
    expect(host.close).toHaveBeenCalledExactlyOnceWith('tab/finished-tab/question/q1')
  })

  it('does not close a notice that already settled', async () => {
    const f = await fixture()
    const h = ownedHost()
    f.configureOwnedNotices(h.host)
    f.spawnToast({ ...finished, kind: 'question', requestId: 'q1' })
    h.settle()
    await flush()
    f.closeToastsMatching(() => true)
    expect(h.host.close).not.toHaveBeenCalled()
  })

  it('closes a whole tab and a single condition by owner path', async () => {
    const f = await fixture()
    const { host } = ownedHost()
    f.configureOwnedNotices(host)
    f.closeOwnedNotices(f.tabNoticeOwner('t/1'))
    f.closeOwnedNotices(f.tabConditionOwner('t/1', 'resume'))
    expect(host.close.mock.calls).toEqual([['tab/t%2F1'], ['tab/t%2F1/resume']])
  })

  it('keeps the existing enabled gate and explicit bypass', async () => {
    const f = await fixture()
    f.configureToastGate({ notificationsEnabled: () => false })
    expect(f.spawnToast(finished)).toBe(false)
    expect(show).not.toHaveBeenCalled()
    expect(f.spawnToast(finished, { bypassEnabledGate: true })).toBe(true)
    await flush()
    expect(f.route).toHaveBeenCalledExactlyOnceWith({ tabId: 'finished-tab' })
  })
})
