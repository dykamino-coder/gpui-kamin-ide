// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginCard } from './PluginCard'
import { toasts } from '../../../signals/toasts'

const bridge = vi.hoisted(() => ({ onMcpServersChanged: vi.fn(), getCatalogIcon: vi.fn(), getPluginContents: vi.fn(), installPlugin: vi.fn(), uninstallPlugin: vi.fn(), updateExtension: vi.fn(), enableExtension: vi.fn(), disableExtension: vi.fn(), getPluginOptionsSchema: vi.fn(async () => null), retryPluginSource: vi.fn(), getPluginSourcePath: vi.fn(), openFolder: vi.fn(), writeClipboard: vi.fn() }))
const host = vi.hoisted(() => ({ browser: false }))
vi.mock('../../../lib/webview-api', () => ({ isBrowserHost: () => host.browser }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
const root = document.createElement('div')
const preview = (server: string) => ({ skills: [], commands: [], agents: [], hooks: [], mcpServers: [server] })
function card(dir: string) {
  act(() => render(<PluginCard name="sample" marketplace="demo" pluginPath={dir}
    counts={{ mcpServers: 1 }} onRefresh={vi.fn()} />, root))
}
function toggle() {
  const button = root.querySelector<HTMLButtonElement>('button[title$="contents"]')
  expect(button).toBeTruthy()
  act(() => button!.click())
}
afterEach(() => {
  act(() => render(null, root))
  for (const call of Object.values(bridge)) call.mockReset()
  toasts.value = []
})

it('loads only on demand and isolates late responses when the source directory changes', async () => {
  let finish!: (value: ReturnType<typeof preview>) => void
  bridge.getPluginContents.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(preview('current-server'))
  card('/first')
  expect(bridge.getPluginContents).not.toHaveBeenCalled()
  toggle()
  toggle()
  toggle()
  expect(bridge.getPluginContents).toHaveBeenCalledTimes(1)
  card('/second')
  expect(root.textContent).toContain('Preview contents')
  toggle()
  await act(async () => { finish(preview('outdated-server')) })
  expect(bridge.getPluginContents).toHaveBeenLastCalledWith('/second')
  expect(root.textContent).toContain('current-server')
  expect(root.textContent).not.toContain('outdated-server')
})

const button = (label: string) => [...root.querySelectorAll('button')].find(b => b.textContent!.includes(label))!

it('says why an install failed and offers it again', async () => {
  const refreshed = vi.fn()
  bridge.installPlugin.mockRejectedValueOnce(new Error('Could not resolve host')).mockResolvedValueOnce(undefined)
  act(() => render(<PluginCard name="sample" marketplace="demo" pluginPath="" isDownloaded={false} onRefresh={refreshed} />, root))
  await act(async () => button('Install').click())
  expect(root.querySelector('[role=alert]')!.textContent).toContain('Could not resolve host')
  expect(refreshed).not.toHaveBeenCalled()
  await act(async () => button('Retry').click())
  expect(root.querySelector('[role=alert]')).toBeNull()
  expect(refreshed).toHaveBeenCalledOnce()
})

it('downloads the files of a plugin only when its contents are asked for', async () => {
  bridge.retryPluginSource.mockResolvedValueOnce({ ok: false, error: 'offline' }).mockResolvedValueOnce({ ok: true })
  bridge.getPluginSourcePath.mockResolvedValue('/downloaded')
  bridge.getPluginContents.mockResolvedValue(preview('its-server'))
  act(() => render(<PluginCard name="sample" marketplace="demo" pluginPath="" isDownloaded={false} onRefresh={vi.fn()} />, root))
  expect(bridge.retryPluginSource).not.toHaveBeenCalled()
  await act(async () => button('Preview contents').click())
  expect(root.textContent).toContain('offline')
  await act(async () => button('Hide contents').click())
  await act(async () => button('Preview contents').click())
  await vi.waitFor(() => expect(root.textContent).toContain('its-server'))
  expect(bridge.getPluginContents).toHaveBeenCalledWith('/downloaded')
})

it('explains a plugin that cannot be installed and offers no install', () => {
  act(() => render(<PluginCard name="sample" marketplace="demo" cloneFailed cloneError="Bridge cannot download it" onRefresh={vi.fn()} />, root))
  expect(root.textContent).toContain('Bridge cannot download it')
  expect(button('Install').disabled).toBe(true)
})

it('says why a plugin was not uninstalled or updated', async () => {
  bridge.getPluginOptionsSchema.mockResolvedValue(null)
  bridge.uninstallPlugin.mockRejectedValueOnce(new Error('required by enabled plugin(s): other@demo'))
  bridge.updateExtension.mockRejectedValueOnce(new Error('disk is full'))
  const refreshed = vi.fn()
  await act(async () => render(<PluginCard name="sample" marketplace="demo" isInstalled enabled isCached onRefresh={refreshed} />, root))
  act(() => button('Uninstall').click())
  await act(async () => button('Confirm?').click())
  await act(async () => button('Update').click())
  expect(toasts.value.map(t => t.message)).toEqual(['required by enabled plugin(s): other@demo', 'disk is full'])
  expect(button('Update').disabled).toBe(false)
  expect(refreshed).not.toHaveBeenCalled()
})

it.each([
  [{ item: { version: '1.4.0' }, unchanged: true }, 'This is the latest version, 1.4.0.'],
  [{ item: { version: '2.0.0' } }, 'Updated: 2.0.0.'],
])('says on the card what an update came to: %j', async (change, line) => {
  bridge.getPluginOptionsSchema.mockResolvedValue(null)
  bridge.updateExtension.mockResolvedValueOnce({ server: { state: 'accepted' }, version: '1', ...change })
  await act(async () => render(<PluginCard name="sample" marketplace="local" isInstalled enabled isCached onRefresh={vi.fn()} />, root))
  await act(async () => button('Update').click())
  expect(root.querySelector('[role=status]')!.textContent).toBe(line)
  expect(toasts.value).toEqual([])
})

it('updates and turns off an installed plugin wherever it came from, and says when the server did not take it', async () => {
  bridge.getPluginOptionsSchema.mockResolvedValue(null)
  bridge.updateExtension.mockResolvedValueOnce({ item: null, server: { state: 'accepted' }, version: '1' })
  bridge.disableExtension.mockResolvedValueOnce({ item: null, server: { state: 'failed', reason: 'User sync error: timed out' }, version: '2' })
  const refreshed = vi.fn()
  await act(async () => render(<PluginCard name="sample" marketplace="local" isInstalled enabled isCached onRefresh={refreshed} />, root))
  await act(async () => button('Update').click())
  expect(bridge.updateExtension).toHaveBeenCalledWith('plugin/sample@local')
  expect(toasts.value).toEqual([])
  await act(async () => button('Disable').click())
  expect(bridge.disableExtension).toHaveBeenCalledWith('plugin/sample@local')
  expect(toasts.value.map(t => [t.title, t.message])).toEqual([['sample: the server did not take the change', 'User sync error: timed out']])
  expect(refreshed).toHaveBeenCalledTimes(2)
})

it('shows the folder and the marketplace of an installed plugin: a click copies, the folder also opens', async () => {
  Object.assign(window, { kaminBridge: bridge })
  const folder = '/home/me/.kbridge/plugins/cache/demo/sample/1.4.0'
  const show = (props: object) => act(() => render(<PluginCard name="sample" marketplace="demo" onRefresh={vi.fn()} {...props} />, root))
  const line = (label: string) => root.querySelector<HTMLButtonElement>(`button[aria-label^="${label}"]`)
  show({ isInstalled: true, isCached: true, installPath: folder, marketplaceAddress: 'owner/repo' })
  expect(line('Copy plugin folder')!.textContent).toBe(folder)
  expect(line('Copy plugin folder')!.title).toContain(folder)
  await act(async () => line('Copy plugin folder')!.click())
  await act(async () => line('Copy marketplace address')!.click())
  expect(bridge.writeClipboard.mock.calls).toEqual([[folder], ['owner/repo']])
  bridge.openFolder.mockRejectedValueOnce(new Error('It is not there any more'))
  await act(async () => line('Open plugin folder')!.click())
  expect(bridge.openFolder).toHaveBeenCalledWith(folder)
  expect(toasts.value.map(t => t.message)).toEqual(['It is not there any more'])

  host.browser = true
  show({ isInstalled: true, isCached: true, installPath: folder, marketplaceAddress: '' })
  host.browser = false
  expect([line('Copy plugin folder'), line('Open plugin folder'), line('Copy marketplace address')].map(Boolean)).toEqual([true, false, false])
  show({ installPath: folder, marketplaceAddress: 'owner/repo' })
  expect([line('Copy plugin folder'), line('Copy marketplace address')].map(Boolean)).toEqual([false, true])
})

it('names the missing actions and does not mark an enabled plugin ready with unmet dependencies', async () => {
  const dependencies = [
    { name: 'map', requested: 'map@partner', installed: true, enabled: true, issue: 'Version 1 does not satisfy ^2' },
    { name: 'notes', requested: 'notes', installed: true, enabled: false },
    { name: 'review', requested: 'review', installed: false, enabled: false },
  ]
  await act(async () => render(<PluginCard name="sample" marketplace="demo" isInstalled enabled isCached
    dependencies={dependencies} onRefresh={vi.fn()} />, root))
  expect(root.textContent).toContain('Version 1 does not satisfy ^2')
  expect(root.textContent).toContain('Enable notes to use this plugin.')
  expect(root.textContent).toContain('Install review to use this plugin.')
  expect(root.querySelector('.fa-check')).toBeNull()
})

it('offers a single confirmed removal for a marketplace installed as a plugin', () => {
  act(() => render(<PluginCard name="sample" marketplace="demo" isInstalled counts={{ isBrokenMarketplace: true }}
    onOpenAsMarketplace={vi.fn()} onRefresh={vi.fn()} />, root))
  expect([...root.querySelectorAll('button')].filter(b => b.textContent?.includes('Uninstall'))).toHaveLength(1)
  act(() => button('Uninstall').click())
  expect(bridge.uninstallPlugin).not.toHaveBeenCalled()
  expect(button('Confirm?')).toBeTruthy()
})

it('uses the nested name only when registered and otherwise keeps the inline list', () => {
  const open = vi.fn()
  const show = (registered: boolean) => act(() => render(<PluginCard name="bundle" marketplace="parent" isInstalled
    counts={{ isBrokenMarketplace: true, nestedMarketplaceName: 'child', nestedMarketplaceRegistered: registered }}
    onOpenAsMarketplace={open} onRefresh={vi.fn()} />, root))
  show(true)
  act(() => button('Open as marketplace').click())
  expect(open).toHaveBeenCalledWith('child')
  show(false)
  expect(button('Open as marketplace')).toBeUndefined()
  expect(button('View sub-plugins')).toBeTruthy()
})

it('uses the switch on the card and reads no options before Configure', async () => {
  bridge.enableExtension.mockResolvedValue({ server: { state: 'accepted' } })
  await act(async () => render(<PluginCard name="demo" marketplace="shop" isInstalled isCached enabled={false}
    hasOptions onRefresh={vi.fn()} />, root))
  expect(root.textContent).toContain('Disabled')
  expect(root.querySelector('[aria-label="Configure plugin options"]')).toBeTruthy()
  expect(bridge.getPluginOptionsSchema).not.toHaveBeenCalled()
  await act(async () => button('Enable').click())
  expect(bridge.enableExtension).toHaveBeenCalledWith('plugin/demo@shop')
})

it('does not fetch values for 100 cached cards before Configure', async () => {
  await act(async () => render(<>{Array.from({ length: 100 }, (_, i) =>
    <PluginCard key={i} name={'p' + i} marketplace="shop" isInstalled isCached enabled hasOptions onRefresh={vi.fn()} />
  )}</>, root))
  expect(root.querySelectorAll('[aria-label="Configure plugin options"]')).toHaveLength(100)
  expect(bridge.getPluginOptionsSchema).not.toHaveBeenCalled()
})

it('follows connector revisions in an open preview and after reopening', async () => {
  const logo = 'data:image/svg+xml;base64,PHN2Zy8+'
  bridge.getCatalogIcon.mockResolvedValue(logo)
  bridge.getPluginContents.mockResolvedValueOnce({ ...preview('map'), serverIcons: ['server:one'] })
    .mockResolvedValueOnce({ ...preview('map'), serverIcons: ['server:three'] })
  card('/plugin')
  await act(async () => toggle())
  expect(bridge.getCatalogIcon).toHaveBeenCalledWith('server:one')
  const changed = bridge.onMcpServersChanged.mock.calls[0]![0]
  await act(async () => changed([{ pluginName: 'sample', marketplace: 'demo', pluginServerName: 'map', iconKey: 'server:two' }]))
  expect(bridge.getCatalogIcon).toHaveBeenLastCalledWith('server:two')
  await act(async () => changed([]))
  expect(root.querySelector('img')).toBeNull()
  toggle()
  await act(async () => toggle())
  expect(bridge.getCatalogIcon).toHaveBeenLastCalledWith('server:three')
})

it.each([
  ['a plugin of commands', { commands: 1 }, { state: 'accepted' }, 'Open chats take the change once they are idle.'],
  ['a plugin with agents', { agents: 1 }, { state: 'accepted' }, 'Its agents change in ChatGPT chats after "Reconnect session".'],
  ['a change that is not sent', {}, { state: 'off', reason: 'Plugins are not sent.' }, 'Plugins are not sent.'],
] as const)('tells when open chats take %s that was turned off', async (_, contents, server, expected) => {
  bridge.disableExtension.mockResolvedValueOnce({ item: { contents }, server })
  act(() => render(<PluginCard name="sample" marketplace="demo" pluginPath="/here" isInstalled enabled counts={{}} onRefresh={vi.fn()} />, root))
  await act(async () => button('Disable').click())
  expect(root.querySelector('[role=status]')!.textContent).toContain(expected)
  expect(root.textContent).not.toMatch(/reopen|restart/i)
  expect(toasts.value).toEqual([])
})
