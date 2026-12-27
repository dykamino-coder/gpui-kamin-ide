import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { browserMcp } from './browser-mcp.mjs'

// Keep the listener below the Linux CI runner's ephemeral port range.
const callbackPort = 28976
const callbackOrigin = `http://localhost:${callbackPort}`

// Both the browser and Bridge run on the isolated fixture loopback.
export async function checkBrowserOAuth(cleanup, root, page, api) {
  const peer = await browserMcp(cleanup, root, 'oauth')
  let challenge, exchanges = 0
  const issuer = createServer(async (req, res) => {
    const url = new URL(req.url, origin)
    if (url.pathname === '/.well-known/oauth-authorization-server') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ issuer: origin, authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token' }))
    } else if (url.pathname === '/authorize') {
      const target = new URL(url.searchParams.get('redirect_uri'))
      if (target.origin !== callbackOrigin || target.pathname !== '/callback') return res.writeHead(400).end()
      challenge = url.searchParams.get('code_challenge')
      target.searchParams.set('code', 'fixture-code')
      target.searchParams.set('state', url.searchParams.get('state'))
      res.writeHead(302, { Location: target.href }).end()
    } else if (url.pathname === '/token') {
      let body = ''
      for await (const chunk of req) body += chunk
      const form = new URLSearchParams(body)
      if (form.get('code') !== 'fixture-code' || !challenge ||
        createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url') !== challenge) {
        return res.writeHead(400).end()
      }
      exchanges++
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ access_token: 'synthetic-fixture-only', token_type: 'Bearer', expires_in: 3600 }))
    } else res.writeHead(404).end()
  })
  await new Promise(resolve => issuer.listen(0, '127.0.0.1', resolve))
  cleanup.defer(() => new Promise(resolve => issuer.close(resolve)))
  const origin = 'http://127.0.0.1:' + issuer.address().port
  const context = page.context()
  await context.route(origin + '/authorize*', route => route.continue())
  await context.route(callbackOrigin + '/callback*', route => route.continue())
  const { id } = await api('addMcpServer', { name: 'oauth_fixture', type: 'http', url: peer.url, enabled: false,
    oauth: { authServerUrl: origin, clientId: 'fixture-client', callbackPort } })
  const status = () => api('oauthMcpStatus', id)
  assert.deepEqual(await status(), { connected: false })
  const cancelled = api('oauthConnectMcpServer', id)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click({ timeout: 4000 }).catch(async cause => {
    // A sign-in that was refused shows no dialog: its reason fails the test, not the missing button.
    const answer = await Promise.race([cancelled, new Promise(resolve => setTimeout(resolve, 100, undefined))])
    throw new Error(`No sign-in dialog: ${answer ? answer.error : 'the host has not answered'}`, { cause })
  })
  assert.equal((await cancelled).ok, false)
  assert.equal(exchanges, 0)
  const attempt = api('oauthConnectMcpServer', id)
  await page.locator('dialog a[href^="' + origin + '/authorize"]').click({ timeout: 4000 })
  assert.deepEqual(await attempt, { ok: true })
  assert.equal(exchanges, 1)
  assert.deepEqual(await status(), { connected: true })
  assert.deepEqual(await api('oauthDisconnectMcpServer', id), { ok: true })
  assert.deepEqual(await status(), { connected: false })
  await api('removeMcpServer', id)
}
