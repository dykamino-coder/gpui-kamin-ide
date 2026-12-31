// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { BasePromptEditor } from './BasePromptEditor'
import { ExportTranscriptsButton } from './ExportTranscriptsButton'
import { PluginFeedback } from '../plugins/PluginFeedback'
import { PluginOptionsModal } from '../plugins/PluginOptionsModal'
import { ConnectorActions } from '../connectors/ConnectorActions'

const api = vi.hoisted(() => ({
  getBasePrompt: vi.fn(async () => 'original'),
  setBasePrompt: vi.fn(async (_: string) => true),
  getPluginOptionsSchema: vi.fn(async () => ({ schema: { label: { type: 'string' } } })),
  savePluginOptions: vi.fn(async () => ({ ok: true, restartRequired: true })),
  onJsonlDownloadAllProgress: () => () => {},
  downloadAllJsonl: vi.fn(async () => ({ success: true, count: 1, dir: '/local-export' })),
  toggleMcpServer: vi.fn(),
  testMcpServer: vi.fn(async () => ({ ok: true, tools: ['read'] })),
  toast: vi.fn(),
  browser: false,
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
vi.mock('../../../lib/webview-api', () => ({ isBrowserHost: () => api.browser }))
vi.mock('../../../lib/host-ready', () => ({ setHostBusy: vi.fn() }))
vi.mock('../../../signals/toasts', () => ({ showToast: api.toast }))
const root = document.createElement('div')
const button = () => root.querySelector('button')!
const edit = (text: string) => act(() => {
  const input = root.querySelector('textarea')!
  input.value = text
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
afterEach(() => {
  render(null, root)
  vi.useRealTimers()
  vi.clearAllMocks()
  api.browser = false
})

it('never marks edits made during a pending save as saved', async () => {
  let resolve!: (ok: boolean) => void
  const pending = new Promise<boolean>(done => { resolve = done })
  api.setBasePrompt.mockReturnValueOnce(pending)
  act(() => render(<BasePromptEditor />, root))
  await act(async () => { await Promise.resolve() })
  act(() => button().click())
  expect(button().disabled).toBe(true)
  edit('newer')
  await act(async () => resolve(true))
  expect(root.textContent).not.toContain('Saved')
  expect(api.setBasePrompt).toHaveBeenCalledWith('original')
  await act(async () => button().click())
  expect(api.setBasePrompt).toHaveBeenCalledWith('newer')
  expect(root.querySelector('[role=status]')?.textContent).toBe('Saved')
  expect(api.toast).not.toHaveBeenCalled()
})

it('keeps the original prompt safe after a failed read and permits retry', async () => {
  api.getBasePrompt.mockRejectedValueOnce(new Error('offline'))
  act(() => render(<BasePromptEditor />, root))
  await act(async () => { await Promise.resolve() })
  expect(root.querySelector('textarea')).toBeNull()
  await act(async () => button().click())
  await act(async () => { await Promise.resolve() })
  expect(root.querySelector('textarea')?.value).toBe('original')
  expect(api.setBasePrompt).not.toHaveBeenCalled()
})

it('does not report rejected writes as saved', async () => {
  api.setBasePrompt.mockResolvedValueOnce(false)
  act(() => render(<BasePromptEditor />, root))
  await act(async () => { await Promise.resolve() })
  await act(async () => button().click())
  expect(root.textContent).not.toContain('Saved')
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
})

it.each([true, false])('keeps only the latest export confirmation (browser=%s)', async browser => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  api.browser = browser
  await act(async () => render(<ExportTranscriptsButton />, root))
  await act(async () => button().click())
  expect(root.textContent).toContain(browser ? 'Downloaded 1 log' : 'Saved 1 log')
  expect(root.textContent?.includes('/local-export')).toBe(!browser)
  act(() => { vi.advanceTimersByTime(4000) })
  await act(async () => button().click())
  act(() => { vi.advanceTimersByTime(1100) })
  expect(root.textContent).toContain('1 log')
  act(() => { vi.advanceTimersByTime(4000) })
  expect(root.textContent).toContain('Download all')
  expect(api.toast).not.toHaveBeenCalled()
})

it('allows retry when plugin options fail to load without writing defaults', async () => {
  api.getPluginOptionsSchema.mockRejectedValueOnce(new Error('offline'))
  act(() => render(<PluginOptionsModal pluginId="sample@test" pluginName="Sample" onClose={vi.fn()} />, root))
  await act(async () => { await Promise.resolve() })
  const save = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')!
  expect(save.disabled).toBe(true)
  act(() => root.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  await act(async () => { await Promise.resolve() })
  expect(save.disabled).toBe(false)
  expect(api.savePluginOptions).not.toHaveBeenCalled()
})

it('shows a single name for a boolean option and saves the switched value', async () => {
  api.getPluginOptionsSchema.mockResolvedValueOnce({ schema: { label: { type: 'boolean' } } })
  act(() => render(<PluginOptionsModal pluginId="sample@test" pluginName="Sample" onClose={vi.fn()} />, root))
  await act(async () => { await Promise.resolve() })
  const toggle = root.querySelector<HTMLButtonElement>('[role=switch]')!
  expect(toggle.textContent?.trim()).toBe('label')
  expect(root.textContent?.match(/label/g)).toHaveLength(1)
  act(() => toggle.click())
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  await act(async () => Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')!.click())
  expect(api.savePluginOptions).toHaveBeenCalledWith('sample@test', { label: true })
})

it('keeps failed plugin changes open and confirms a retry outside the closed dialog', async () => {
  const close = vi.fn()
  api.savePluginOptions.mockResolvedValueOnce({ ok: false, restartRequired: false })
  act(() => render(<PluginFeedback>
    <PluginOptionsModal pluginId="sample@test" pluginName="Sample" onClose={close} />
  </PluginFeedback>, root))
  await act(async () => { await Promise.resolve() })
  const save = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Save')!
  await act(async () => save.click())
  expect(close).not.toHaveBeenCalled()
  expect(api.toast).toHaveBeenCalledWith(expect.objectContaining({ type: 'error' }))
  await act(async () => save.click())
  expect(close).toHaveBeenCalledOnce()
  act(() => render(<PluginFeedback>{null}</PluginFeedback>, root))
  expect(root.textContent).toContain('Sample · Options saved. Reopen existing chats')
  expect(api.toast).toHaveBeenCalledOnce()
})

it('reports MCP results once and clears testing state after transport failure', async () => {
  const status = vi.fn()
  await act(async () => render(<ConnectorActions serverId="a" serverName="A" enabled autoDiscovered
    hasOAuth={false} onRemoved={vi.fn()} onEdit={vi.fn()} onStatusChange={status} />, root))
  const toggle = root.querySelector<HTMLButtonElement>('[role="switch"]')!
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  act(() => toggle.click())
  expect(api.toggleMcpServer).toHaveBeenCalledWith('a', false)
  const test = Array.from(root.querySelectorAll('button')).find(b => b.textContent === 'Test')!
  await act(async () => test.click())
  expect(status).toHaveBeenLastCalledWith('connected', 'connected — 1 tool', 'a')
  expect(api.toast).not.toHaveBeenCalled()
  api.testMcpServer.mockRejectedValueOnce(new Error('offline'))
  await act(async () => test.click())
  expect(status).toHaveBeenLastCalledWith('error', 'test failed — offline', 'a')
  api.testMcpServer.mockResolvedValueOnce({ ok: false, tools: [], error: 'spawn missing ENOENT' } as never)
  await act(async () => test.click())
  expect(status).toHaveBeenLastCalledWith('error', 'error — spawn missing ENOENT', 'a')
  expect(api.toast).not.toHaveBeenCalled() // the row beside the button says it
})
