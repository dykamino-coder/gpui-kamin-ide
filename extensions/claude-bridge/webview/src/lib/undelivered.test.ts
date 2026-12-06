import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('../signals/toasts', () => ({ showToast: vi.fn() }))
import { onUndelivered, resendUndelivered } from './undelivered'
import { submissions } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import { createBridgeTransport } from '../../../browser-client/src/transport'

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
    expect(resendUndelivered(bridge, 'sub-9')).toBe(true)
    expect(resendUndelivered(bridge, 'sub-9')).toBe(false) // a second click does not send again
    expect(bridge.submitText).toHaveBeenCalledExactlyOnceWith('tab-1', 'hello', 'sub-9', undefined)
  })

  it('an approval or switch is reported, never silently lost', () => {
    onUndelivered('permission-response', ['req-1', { behavior: 'allow' }])
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Not confirmed' }))
  })
})
