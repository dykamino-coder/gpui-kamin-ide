// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

const host = vi.hoisted(() => ({ receive: (_: any) => {}, disconnect: () => {}, frames: [] as any[] }))
vi.mock('./webview-api.js', () => ({ vscodeApi: {
  postMessage: (frame: any) => { if (frame.kind === 'invoke') host.frames.push(frame) }, getState: () => null, setState: () => {},
  onHostMessage: (callback: typeof host.receive) => { host.receive = callback; return () => {} },
  onDisconnect: (callback: typeof host.disconnect) => { host.disconnect = callback; return () => {} },
} }))
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
import { showToast } from '../signals/toasts'
import { ownErrors } from './own-errors'

const REASON = 'There is already a marketplace "mine". Give this one another name.'
let bridge: KaminBridgeApi
let logged: ReturnType<typeof vi.spyOn>

/** The host refuses the last request. */
function refuse(error = REASON): void {
  const { id, generation } = host.frames.at(-1)
  host.receive({ kind: 'invoke-reply', id, generation, ok: false, error, errorCode: 'MARKETPLACE_EXISTS' })
}

beforeEach(async () => {
  logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  host.frames = []
  await import('../bridge-shim')
  bridge = window.kaminBridge
  vi.mocked(showToast).mockClear()
})
afterEach(() => { vi.restoreAllMocks(); vi.resetModules() })

it('a refusal nobody shows is a message with the reason alone; the log names the request', async () => {
  const asked = bridge.addMarketplace(null, 'owner/mine', null)
  refuse()
  await expect(asked).rejects.toThrow(REASON)
  expect(showToast).toHaveBeenCalledExactlyOnceWith({ type: 'error', title: REASON, duration: 0 })
  expect(logged).toHaveBeenCalledWith(`[bridge] plugins:add-marketplace: ${REASON}`)
})

it('a refusal the caller shows is no second message, and is logged all the same', async () => {
  const asked = ownErrors(bridge).addMarketplace(null, 'owner/mine', null)
  refuse()
  await expect(asked).rejects.toMatchObject({ message: REASON, code: 'MARKETPLACE_EXISTS' })
  expect(showToast).not.toHaveBeenCalled()
  expect(logged).toHaveBeenCalledWith(`[bridge] plugins:add-marketplace: ${REASON}`)
})

it('a request made of several steps stays with the caller too', async () => {
  const opened = ownErrors(bridge).createTab({ serverUrl: 'ws://localhost', token: 't' })
  refuse('No such folder')
  await expect(opened).rejects.toThrow('No such folder')
  expect(showToast).not.toHaveBeenCalled()
})

it('a lost connection is told once unless every waiting caller tells it', async () => {
  // The start-up reads the page asked for itself are answered first.
  for (const { id, generation } of host.frames) host.receive({ kind: 'invoke-reply', id, generation, ok: true, result: null })
  const own = ownErrors(bridge).listMarketplaces().catch((error: Error) => error.message)
  host.disconnect()
  expect(await own).toMatch(/Disconnected.*outcome may be unknown/)
  expect(showToast).not.toHaveBeenCalled()

  const both = [ownErrors(bridge).listMarketplaces(), bridge.getMachineId()].map(asked => asked.catch((error: Error) => error.message))
  host.disconnect()
  await Promise.all(both)
  expect(showToast).toHaveBeenCalledTimes(1)
  expect(vi.mocked(showToast).mock.calls[0]![0].title).toMatch(/^Disconnected from KBridge\. Requests without an answer: 2;/)
})

it('a bridge without the pair is asked as it is', () => {
  const plain = { openFolder: vi.fn() }
  expect(ownErrors(plain)).toBe(plain)
})
