import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
import { onUndelivered, resendUndelivered } from './undelivered'
import { forgetSubmissions, receiveSubmission, submissions } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import { createBridgeTransport } from '@kamin/bridge-browser-client/transport'

beforeEach(() => {
  submissions.value = new Map()
})

describe('a frame the host could not confirm fails its caller visibly', () => {
  it('an invoke rejects instead of waiting for its deadline', async () => {
    const posted: any[] = []
    const t = createBridgeTransport({
      postMessage: (m: unknown) => {
        posted.push(m)
      },
      getState: () => undefined,
      setState: () => {},
    } as any)
    const pending = t.inv('tab:create', { cwd: '/p' })
    t.undelivered(posted.find((m) => m.kind === 'invoke'))
    await expect(pending).rejects.toThrow(/did not confirm delivery/)
  })

  it('a prompt becomes an unconfirmed receipt; Retry resends the same id once', () => {
    onUndelivered('pty-submit-text', ['tab-1', 'hello', 'sub-9', undefined])
    const row = submissions.value.get('tab-1')!.find((s) => s.id === 'sub-9')!
    expect(row.state).toBe('uncertain')
    expect(row.retryable).toBe(true)
    const bridge = { submitText: vi.fn() }
    expect(resendUndelivered(bridge, 'tab-1', 'sub-9')).toBe(true)
    expect(resendUndelivered(bridge, 'tab-1', 'sub-9')).toBe(false) // a second click does not send again
    expect(bridge.submitText).toHaveBeenCalledExactlyOnceWith('tab-1', 'hello', 'sub-9', undefined)
  })

  it('isolates equal ids and their original attachments across tabs', () => {
    const bridge = { submitText: vi.fn() }
    const a = { attachments: [{ path: 'a.png' }] }
    const b = { attachments: [{ path: 'b.png' }] }
    onUndelivered('pty-submit-text', ['first', 'one', 'same', a])
    onUndelivered('pty-submit-text', ['second', 'two', 'same', b])
    expect(resendUndelivered(bridge, 'first', 'same')).toBe(true)
    expect(bridge.submitText).toHaveBeenCalledExactlyOnceWith('first', 'one', 'same', a)
    expect(resendUndelivered(bridge, 'second', 'same')).toBe(true)
    expect(bridge.submitText).toHaveBeenLastCalledWith('second', 'two', 'same', b)
  })

  it('drops retries on close and ignores transport failures after confirmation', () => {
    const bridge = { submitText: vi.fn() }
    const args = ['closed', 'hello', 'lost']
    onUndelivered('pty-submit-text', args)
    forgetSubmissions('closed')
    expect(resendUndelivered(bridge, 'closed', 'lost')).toBe(false)
    receiveSubmission('closed', { id: 'lost', state: 'read', committed: true })
    onUndelivered('pty-submit-text', args)
    expect(submissions.value.get('closed')?.[0]?.state).toBe('read')
    expect(resendUndelivered(bridge, 'closed', 'lost')).toBe(false)
    expect(bridge.submitText).not.toHaveBeenCalled()
  })

  it('keeps the first retry available after 64 other unconfirmed sends', () => {
    const bridge = { submitText: vi.fn() }
    for (let i = 0; i <= 64; i++) onUndelivered('pty-submit-text', ['burst', 'msg', 'n' + i])
    expect(resendUndelivered(bridge, 'burst', 'n0')).toBe(true)
    expect(bridge.submitText).toHaveBeenCalledExactlyOnceWith('burst', 'msg', 'n0', undefined)
  })

  it('an approval or switch is reported, never silently lost', () => {
    onUndelivered('permission-response', ['req-1', { behavior: 'allow' }])
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Not confirmed' }))
  })
})
