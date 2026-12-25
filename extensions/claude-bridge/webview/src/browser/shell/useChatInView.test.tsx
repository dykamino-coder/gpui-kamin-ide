// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { expect, it, vi } from 'vitest'

const host = vi.hoisted(() => ({ sent: [] as unknown[], receive: undefined as ((frame: unknown) => void) | undefined }))
vi.mock('../../lib/webview-api', () => ({
  vscodeApi: { onHostMessage: (receive: (frame: unknown) => void) => { host.receive = receive; return () => { host.receive = undefined } } },
  sendToWorkspaceHost: (_api: unknown, channel: string, ...args: unknown[]) => { host.sent.push([channel, ...args]) },
}))
import { useChatInView } from './useChatInView'

function Page({ shown }: { shown: boolean }) { useChatInView(shown); return null }

it('the host is told what the person sees: the panel, the window, and again on a new connection', () => {
  const root = document.createElement('div')
  const said = () => host.sent.splice(0).map((frame) => (frame as unknown[])[1])
  act(() => render(<Page shown />, root))
  expect(host.sent).toEqual([['workspace:chat-visible', true]])
  said()
  act(() => render(<Page shown={false} />, root))
  expect(said()).toEqual([false])
  act(() => render(<Page shown />, root))
  expect(said()).toEqual([true])

  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  document.dispatchEvent(new Event('visibilitychange'))
  expect(said()).toEqual([false])
  host.receive!({ kind: 'event', channel: 'workspace:snapshot-start', args: [] })
  expect(said()).toEqual([false])
  visibility.mockReturnValue('visible')
  document.dispatchEvent(new Event('visibilitychange'))
  expect(said()).toEqual([true])

  act(() => render(null, root))
  document.dispatchEvent(new Event('visibilitychange'))
  expect(said()).toEqual([])
  expect(host.receive).toBeUndefined()
})
