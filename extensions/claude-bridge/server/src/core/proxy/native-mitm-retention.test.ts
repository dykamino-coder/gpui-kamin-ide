import { EventEmitter } from 'node:events'
import type { SecureContext } from 'node:tls'
import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sni: undefined as undefined | ((host: string, cb: (error: Error | null, ctx?: SecureContext) => void) => void),
  context: vi.fn(() => ({})),
  generation: 0,
}))
vi.mock('undici', () => ({ fetch: vi.fn() }))
vi.mock('./outbound-tls', () => ({ createOutboundDispatcher: async () => ({ close: async () => {} }) }))
vi.mock('../config/settings', () => ({ getSetting: () => '' }))
vi.mock('../logging', () => ({ warnLog: vi.fn() }))
vi.mock('./ca-store', () => ({ getOrCreateBridgeCA: async () => ({}) }))
vi.mock('./leaf-cert', () => ({
  mintLeafCert: async (host: string) => ({ certPem: `${host}-${mocks.generation}`, keyPem: 'synthetic' }),
}))
vi.mock('node:tls', () => ({ createSecureContext: mocks.context }))
vi.mock('node:https', () => ({
  createServer: (opts: { SNICallback: typeof mocks.sni }) => {
    mocks.sni = opts.SNICallback
    return new EventEmitter()
  },
}))
vi.mock('node:net', () => ({
  createServer: () =>
    Object.assign(new EventEmitter(), {
      listen: (_port: number, _host: string, done: () => void) => done(),
      address: () => ({ port: 12345 }),
    }),
}))
import { startNativeMitm } from './native-mitm'
import { runtimeCounterValues } from '../utils/runtime-counters'

it('bounds retained TLS contexts across host churn and rebuilds rotated certificates', async () => {
  await startNativeMitm({ ptySessionId: 'synthetic', onEntryUpdate: vi.fn() })
  const handshake = (host: string) =>
    new Promise<SecureContext | undefined>((resolve, reject) => {
      mocks.sni!(host, (error, ctx) => (error ? reject(error) : resolve(ctx)))
    })
  for (let i = 0; i < 1000; i++) await handshake(`synthetic-${i}.invalid`)
  expect(runtimeCounterValues().secureContexts).toBe(256)
  const latest = await handshake('synthetic-999.invalid')
  expect(mocks.context).toHaveBeenCalledTimes(1000)
  expect(await handshake('synthetic-999.invalid')).toBe(latest)
  mocks.generation++
  expect(await handshake('synthetic-999.invalid')).not.toBe(latest)
  expect(mocks.context).toHaveBeenCalledTimes(1001)
  for (let i = 1000; i < 2000; i++) await handshake(`synthetic-${i}.invalid`)
  expect(runtimeCounterValues().secureContexts).toBe(256)
})
