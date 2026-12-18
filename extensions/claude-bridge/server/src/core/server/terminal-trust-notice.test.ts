import { describe, expect, it, vi } from 'vitest'
import { WebSocket as WS } from 'ws'

vi.mock('../network/trust-cause', () => ({
  trustCause: vi.fn(async (_engine: string, text: string) => (/unknown authority/.test(text) ? 'named cause' : null)),
}))
import { trustCause } from '../network/trust-cause'
import { terminalTrustNotice } from './terminal-trust-notice'

const socket = () => ({ readyState: WS.OPEN, send: vi.fn() }) as unknown as WS & { send: ReturnType<typeof vi.fn> }

describe('console notice for an untrusted chain', () => {
  it('names the cause once above the terminal, across split and coloured output', async () => {
    const ws = socket()
    const watch = terminalTrustNotice('/ws/terminal?engine=antigravity&command=login', ws)
    watch('Signing in...\r\n\x1b[31mx509: certificate signed')
    watch(' by unknown authority\x1b[0m\r\n')
    watch('x509: certificate signed by unknown authority')
    await vi.waitFor(() => expect(ws.send).toHaveBeenCalledOnce())
    expect(JSON.parse(String(ws.send.mock.calls[0]![0]))).toMatchObject({ type: 'notice', data: 'named cause' })
    expect(trustCause).toHaveBeenCalledOnce()
    expect(vi.mocked(trustCause).mock.calls[0]![0]).toBe('antigravity')
  })

  it('stays quiet for other output', async () => {
    const ws = socket()
    terminalTrustNotice('/ws/terminal?engine=codex&command=login', ws)('Logged in using ChatGPT\r\n')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(ws.send).not.toHaveBeenCalled()
  })
})
