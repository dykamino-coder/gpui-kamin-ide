// Inert BridgeHost fixtures for the router tests of the core and of an
// embedder's adapter: the actual methods on an object built from the class's
// prototype, so the constructor's service and network startup stays out.
import { vi } from 'vitest'
import { InvokeDiagnostics, type SafeInvokeBoundary } from './invoke-diagnostics'
import { DeferredReplies } from './deferred-replies'

type HostClass = { prototype: object }

/** The invoke route of `Host` with diagnostics recorded, for one source view. */
export function routerOf(Host: HostClass, postMessage: (frame: any) => Promise<boolean>) {
  const records: SafeInvokeBoundary[] = []
  const source = { postMessage }
  const observer = new InvokeDiagnostics<object>(event => records.push(event))
  observer.attach(source)
  const host = Object.assign(Object.create(Host.prototype), { event: { sender: {} }, invokeDiagnostics: observer, deferredReplies: new DeferredReplies<object>() })
  return { host, source, records, observer }
}

/** The fan-out of `Host` to a chat, a tools and a customize view. */
export function fanOutOf<H>(Host: HostClass) {
  const got = new Map<string, string[]>()
  const views = (['chat', 'tools', 'customize'] as const).map((role) => {
    const seen: string[] = []
    got.set(role, seen)
    return { role, view: { postMessage: async (frame: { channel: string }) => { seen.push(frame.channel); return true } } }
  })
  const host = Object.assign(Object.create(Host.prototype), {
    webviews: new Set(views.map((v) => v.view)),
    webviewRoles: new Map(views.map((v) => [v.view, v.role])),
    resync: { isHidden: () => false, markStale: () => {} },
    tabManager: { forgetTerminalView: vi.fn() },
  }) as H
  return { host, got }
}

/** A fan-out host of `Host` that files messages in `dir` for chat `tab-1`;
 *  `E` names the further methods a test calls on it. */
export async function filingHostOf<E = unknown>(Host: HostClass, dir: string) {
  const { NativeSubmissions } = await import('./main/native-submissions')
  const f = fanOutOf<object>(Host)
  const published: Array<{ channel: string; args: unknown[] }> = []
  const host = f.host as unknown as {
    onMessage(msg: unknown, source: unknown): Promise<void>
    event: unknown
    submissions: unknown
    tabManager: Record<string, unknown>
  }
  host.event = { sender: 'sink' }
  Object.assign(host.tabManager, { getConnection: (id: string) => (id === 'tab-1' ? {} : undefined) })
  host.submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
    publish: (channel, ...args) => { published.push({ channel, args }) },
    entries: () => [],
    chat: (id) => id,
  })
  return { host: host as typeof host & E, published }
}
