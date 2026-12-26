import { afterEach, expect, it, vi } from 'vitest'
import { httpFetch } from './http-fetch'

afterEach(() => vi.unstubAllGlobals())

const failure = async (cause?: object): Promise<any> => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(Object.assign(new TypeError('fetch failed'), { cause })))
  return httpFetch('https://mcp.example.test/rpc', {}, {}, undefined, undefined).then(() => null, error => error)
}

it.each([
  ['ENOTFOUND', 'DNS lookup failed'],
  ['ECONNREFUSED', 'Nothing listening on mcp.example.test'],
  ['ECONNRESET', 'Connection reset by mcp.example.test'],
  ['ETIMEDOUT', 'timed out'],
  ['CERT_HAS_EXPIRED', 'certificate has expired'],
  ['SELF_SIGNED_CERT_IN_CHAIN', 'NODE_EXTRA_CA_CERTS'],
  ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'NODE_EXTRA_CA_CERTS'],
  ['DEPTH_ZERO_SELF_SIGNED_CERT', 'missing private CA root'],
])('names the cause %s and what to do about it', async (code, hint) => {
  const error = await failure({ code })
  expect(error.message).toContain(`code=${code}`)
  expect(error.hint).toContain(hint)
})

it('gives no advice about a cause it does not know', async () => {
  expect((await failure({ code: 'EPROTO' })).hint).toBeNull()
  expect((await failure()).hint).toBeNull()
})
