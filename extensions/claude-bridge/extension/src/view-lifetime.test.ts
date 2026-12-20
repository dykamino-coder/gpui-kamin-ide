// What a webview view registers lives as long as that view: a view resolved
// again and again (VS Code disposes and re-resolves hidden views) must not grow
// the extension's subscriptions, and extension teardown still disposes the
// views that are alive then.
import { expect, it, vi } from 'vitest'
import { ViewLifetimes } from './view-lifetime'

function fakeView() {
  const listeners: (() => void)[] = []
  return {
    onDidDispose: (fn: () => void) => { listeners.push(fn); return { dispose: vi.fn() } },
    close: () => listeners.splice(0).forEach(fn => fn()),
  }
}

it('a disposed view releases what it registered and leaves no entry behind', () => {
  const lifetimes = new ViewLifetimes()
  for (let i = 0; i < 50; i++) {
    const view = fakeView()
    const attached = { dispose: vi.fn() }
    const visibility = { dispose: vi.fn() }
    lifetimes.bind(view, attached, visibility)
    view.close()
    expect(attached.dispose).toHaveBeenCalledOnce()
    expect(visibility.dispose).toHaveBeenCalledOnce()
  }
  expect(lifetimes.size).toBe(0)
})

it('extension teardown disposes the views alive at that moment, once', () => {
  const lifetimes = new ViewLifetimes()
  const view = fakeView()
  const attached = { dispose: vi.fn() }
  lifetimes.bind(view, attached)
  lifetimes.dispose()
  view.close()
  expect(attached.dispose).toHaveBeenCalledOnce()
  expect(lifetimes.size).toBe(0)
})
