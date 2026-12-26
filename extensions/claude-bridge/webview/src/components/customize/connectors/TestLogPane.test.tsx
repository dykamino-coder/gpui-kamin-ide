// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { TestLogPane } from './TestLogPane'

const root = document.createElement('div')
// Effects run when act ends, and what they asked for answers after that.
async function step(action: () => void): Promise<void> {
  act(action)
  await act(async () => { await new Promise(done => setTimeout(done)) })
}
afterEach(() => {
  act(() => render(null, root))
  vi.unstubAllGlobals()
})

it('says why the connection log did not load and reads it again on Retry', async () => {
  const getMcpTestLog = vi.fn().mockRejectedValueOnce(new Error('host is gone'))
    .mockResolvedValue([{ ts: 1, level: 'info', msg: 'connected' }])
  vi.stubGlobal('kaminBridge', { getMcpTestLog, onMcpTestLog: () => () => {}, onMcpTestLogCleared: () => () => {} })
  await step(() => render(<TestLogPane serverId="one" />, root))
  expect(root.querySelector('[role=alert]')!.textContent).toContain('host is gone')
  expect(root.textContent).not.toContain('No log yet')
  await step(() => root.querySelector<HTMLButtonElement>('[role=alert] button')!.click())
  expect(root.querySelector('[role=alert]')).toBeNull()
  expect(root.textContent).toContain('connected')
})
