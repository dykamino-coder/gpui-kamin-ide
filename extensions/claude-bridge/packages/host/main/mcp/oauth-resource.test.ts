// Authorization obligations of the revisions the client offers: the RFC 8707
// resource parameter in authorization and token requests (2025-06-18) and
// OpenID Connect discovery after RFC 8414 (2025-11-25).
import { getEventListeners } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { authorize, discoverAuthorizationServerMetadata, refreshAccessToken } from './oauth-flow'
import { canonicalResource, metadataCandidates } from './oauth-resource'

const metadata = { authorization_endpoint: 'https://auth.example/authorize', token_endpoint: 'https://auth.example/token' }
const tokenAnswer = () => new Response(JSON.stringify({ access_token: 'synthetic-access', refresh_token: 'synthetic-refresh' }), { status: 200 })

describe('MCP OAuth resource and discovery', () => {
  it('names the MCP server canonically', () => {
    expect(canonicalResource('HTTPS://MCP.Example.com/')).toBe('https://mcp.example.com')
    expect(canonicalResource('https://mcp.example.com/server/mcp#x')).toBe('https://mcp.example.com/server/mcp')
    expect(canonicalResource(undefined)).toBeUndefined()
  })

  it('tries RFC 8414 then OpenID Connect discovery in the specified order', () => {
    expect(metadataCandidates('https://auth.example')).toEqual([
      'https://auth.example/.well-known/oauth-authorization-server',
      'https://auth.example/.well-known/openid-configuration',
    ])
    expect(metadataCandidates('https://auth.example/tenant1/').slice(0, 3)).toEqual([
      'https://auth.example/.well-known/oauth-authorization-server/tenant1',
      'https://auth.example/.well-known/openid-configuration/tenant1',
      'https://auth.example/tenant1/.well-known/openid-configuration',
    ])
  })

  it('finds an OpenID Connect-only authorization server', async () => {
    const asked: string[] = []
    const fetchImpl = (async (url: string) => {
      asked.push(url)
      return url.endsWith('/openid-configuration') ? new Response(JSON.stringify(metadata)) : new Response('', { status: 404 })
    }) as unknown as typeof fetch
    expect(await discoverAuthorizationServerMetadata('https://auth.example', fetchImpl)).toEqual(metadata)
    expect(asked).toEqual(['https://auth.example/.well-known/oauth-authorization-server', 'https://auth.example/.well-known/openid-configuration'])
  })

  it('sends the resource in the authorization request, the code exchange and the refresh', async () => {
    const bodies: URLSearchParams[] = []
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(new URLSearchParams(String(init.body)))
      return tokenAnswer()
    }) as unknown as typeof fetch
    let authorizationUrl = ''
    await authorize({
      metadata, clientId: 'synthetic-client', resource: 'https://mcp.example.com',
      openAuthorizationUrl: async (url) => {
        authorizationUrl = url
        const state = new URL(url).searchParams.get('state')!
        const redirect = new URL(url).searchParams.get('redirect_uri')!
        await fetch(`${redirect}?code=synthetic-code&state=${encodeURIComponent(state)}`).catch(() => {})
      },
    }, fetchImpl)
    expect(new URL(authorizationUrl).searchParams.get('resource')).toBe('https://mcp.example.com')
    expect(bodies[0]!.get('resource')).toBe('https://mcp.example.com')
    await refreshAccessToken(metadata.token_endpoint, 'synthetic-client', 'synthetic-refresh', undefined, fetchImpl, 'https://mcp.example.com')
    expect(bodies[1]!.get('resource')).toBe('https://mcp.example.com')
  }, 15_000)
})

it('does not open a browser after an already cancelled sign-in', async () => {
  const openAuthorizationUrl = vi.fn(() => { throw new Error('Unexpected browser') })
  await expect(authorize({
    metadata, clientId: 'fixture', openAuthorizationUrl, signal: AbortSignal.abort(),
  })).rejects.toThrow(/abort/i)
  expect(openAuthorizationUrl).not.toHaveBeenCalled()
})

it('removes the callback listener even if opening the browser fails', async () => {
  const { signal } = new AbortController()
  await expect(authorize({
    metadata, clientId: 'fixture', signal,
    openAuthorizationUrl() { throw new Error('No browser') },
  })).rejects.toThrow('No browser')
  expect(getEventListeners(signal, 'abort')).toHaveLength(0)
})

it('cancels the pending exchange and discards a late answer', async () => {
  const cancel = new AbortController()
  const flow = authorize({
    metadata, clientId: 'fixture', signal: cancel.signal,
    openAuthorizationUrl: async url => {
      const query = new URL(url).searchParams
      const target = new URL(query.get('redirect_uri')!)
      target.hostname = '127.0.0.1'
      target.searchParams.set('state', query.get('state')!)
      target.searchParams.set('code', 'fixture')
      await (await fetch(target)).text()
    },
  }, async () => {
    cancel.abort()
    return tokenAnswer()
  })
  await expect(flow).rejects.toThrow(/abort/i)
})
