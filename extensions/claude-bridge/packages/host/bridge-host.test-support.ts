// A real page host for the tests of the core and of an embedder's adapter: the
// pages are inert, the chats are what a test gives, and none of the services a
// whole BridgeHost starts.
import { vi } from 'vitest'
import type { ViewOptions, WebviewRole } from './attached-views'
import type { SafeInvokeBoundary } from './invoke-diagnostics'
import type { NativeSubmissions } from './main/native-submissions'
import { PageHost, type PageTabs } from './page-host'

export type TestFrame = { kind?: string; channel: string; args: any[]; [key: string]: any }

/** Every queued delivery and its result. */
export const settle = async (turns = 8): Promise<void> => {
  for (let i = 0; i < turns; i++) await new Promise(resolve => setImmediate(resolve))
}

/** One page: what it was sent, and `say`, a frame of its own (done once the host
 *  has handled it). `post` decides what it takes. */
export function testPage(post?: (frame: any) => Promise<boolean>) {
  const seen: TestFrame[] = []
  let listener: ((frame: unknown) => unknown) | undefined
  const take = post ?? (async (frame: TestFrame) => { seen.push(frame); return true })
  const view = {
    // A pack reaches the page's listeners frame by frame (contracts/message-parts.ts).
    postMessage: vi.fn(async (frame: any): Promise<boolean> =>
      frame?.kind === 'pack' ? (await Promise.all(frame.frames.map(take))).every(Boolean) : take(frame)),
    onDidReceiveMessage: (fn: (frame: unknown) => unknown) => { listener = fn; return { dispose() { listener = undefined } } },
  }
  return { view, seen, say: async (frame: object): Promise<void> => { await listener?.(frame) } }
}

type Ledgers = { submissions?: NativeSubmissions; drafts?: object }

/** `Host`: the class whose methods are tested; its page state is the core's. */
export function pageHostOf<H = PageHost>(options: {
  Host?: { prototype: object }
  tabs?: object
  partedPosts?: boolean
} = {}) {
  const records: SafeInvokeBoundary[] = []
  const tabs = {
    acts: { forgetTerminalView: vi.fn() }, getConnection: () => undefined,
    tabListSnapshot: () => ({ revision: 1, tabs: [] }), activeSwitch: () => ({ tabId: 'tab', seq: 1, generation: 'g' }),
    ...options.tabs,
  }
  const core = new PageHost<PageTabs>(() => tabs as never, { partedPosts: options.partedPosts, recordInvoke: event => records.push(event) })
  if (options.Host) Object.setPrototypeOf(core, options.Host.prototype)
  const host = core as unknown as H & PageHost
  const attach = (role: WebviewRole = 'chat', viewOptions?: ViewOptions, post?: Parameters<typeof testPage>[0]) => {
    const page = testPage(post)
    const attached = host.attach(page.view as never, role, viewOptions)
    return { ...page, dispose: () => attached.dispose() }
  }
  const file = (ledgers: Ledgers) => { Object.assign(core, ledgers) }
  return { host, tabs, records, attach, file }
}

/** The host's ledger of messages and questions: filed in `dir`, or in memory. */
export async function submissionsFor(publish: (channel: string, ...args: unknown[]) => void, dir?: string,
  context: Partial<ConstructorParameters<typeof NativeSubmissions>[0]> = {}): Promise<NativeSubmissions> {
  const { NativeSubmissions } = await import('./main/native-submissions')
  return new NativeSubmissions({
    storageDir: () => dir ?? '', entries: () => [], chat: id => id, publish,
    config: () => ({ serverUrl: 'ws://synthetic.invalid', token: 'synthetic-not-a-credential' }),
    ...(dir ? {} : { storage: { load: () => ({ submissions: [], consumedRows: [] }), save: () => {} } }),
    ...context,
  })
}

/** A host that files messages in `dir` for chat `tab-1`, and what it published. */
export async function filingHostOf<H = PageHost>(dir: string, Host?: { prototype: object }) {
  const f = pageHostOf<H>({ Host, tabs: { getConnection: (id: string) => (id === 'tab-1' ? {} : undefined) } })
  const published: Array<{ channel: string; args: unknown[] }> = []
  f.file({ submissions: await submissionsFor((channel, ...args) => { published.push({ channel, args }) }, dir) })
  return { ...f, page: f.attach(), published }
}
