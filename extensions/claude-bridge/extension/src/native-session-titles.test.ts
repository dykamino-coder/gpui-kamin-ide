// Live acceptance 1.0.182-b (TITLE-DEFAULT-NAME-182): the IDE's automatic
// "Session N" name was sent to the server as a saved title and outranked the
// first prompt, so new Claude and Codex chats kept "Session N". Only a name the
// person typed is sent.
import { beforeEach, expect, it, vi } from 'vitest'
import type { BridgeHost } from './bridge-host'

const h = vi.hoisted(() => ({ all: [] as unknown[], changed: undefined as undefined | (() => void) }))
vi.mock('kaminide', () => ({
  sessions: {
    get all() { return h.all },
    onDidChangeSessions: (listener: () => void) => { h.changed = listener; return { dispose: vi.fn() } },
  },
}))
vi.mock('@kaminide/host-compat', () => ({ ipcMain: { on: vi.fn(), removeListener: vi.fn() } }))
import { installNativeSessionTitles } from './native-session-titles'

const request = vi.fn<typeof fetch>()
const session = (name: string, conversationId: string, nameSetByUser?: boolean) => ({
  id: `kamin-${conversationId}`,
  name,
  metadata: { bridge: { conversationId }, ...(nameSetByUser === undefined ? {} : { nameSetByUser }) },
})
const hooks: { onStatus?: (id: string, status: string) => void } = {}
const connected = () => hooks.onStatus?.('tab', 'connected')
function install() {
  const host = {
    getConfigStore: () => ({ onDidChange: () => () => {}, get: () => ({ serverUrl: 'ws://bridge.invalid', token: 'test-owner' }) }),
    getTabManager: () => ({ hooks }),
  }
  return installNativeSessionTitles(host as unknown as BridgeHost)
}
const sent = () => request.mock.calls.map(([url, init]) => [String(url).split('/').at(-2), JSON.parse(String(init?.body))])

beforeEach(() => {
  request.mockReset().mockResolvedValue(new Response(null, { status: 200 }))
  vi.stubGlobal('fetch', request)
  h.all = []
})

it('never sends the automatic or server-echoed IDE name, only the name the person typed', async () => {
  h.all = [
    session('Session 112', 'claude-chat'),
    session('Session 114', 'codex-chat', false),
    session('List the files in the folder', 'echoed-chat', false),
    session('Parser project', 'renamed-chat', true),
  ]
  const titles = install()
  expect(request).not.toHaveBeenCalled()
  connected()
  await Promise.resolve()
  expect(sent()).toEqual([['renamed-chat', { title: 'Parser project', source: 'custom' }]])
  titles.dispose()
})

it('sends a rename the moment the person makes it, and nothing for later automatic names', async () => {
  h.all = [session('Session 118', 'chat')]
  const titles = install()
  h.all = [session('Reply with only OK', 'chat', false)]
  h.changed?.()
  expect(request).not.toHaveBeenCalled()
  h.all = [session('My chat', 'chat', true)]
  h.changed?.()
  await Promise.resolve()
  expect(sent()).toEqual([['chat', { title: 'My chat', source: 'custom' }]])
  titles.dispose()
})
