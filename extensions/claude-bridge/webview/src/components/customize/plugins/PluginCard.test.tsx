// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { PluginCard } from './PluginCard'

const bridge = vi.hoisted(() => ({ getPluginContents: vi.fn() }))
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
  bridge.getPluginContents.mockReset()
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
