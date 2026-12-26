import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HttpRequest } from '@kamin/bridge-client/http'
import { BridgeServerSilent, workspaceHttp } from '../src/workspace-http'

function host(answers: Record<string, { status: number; body?: unknown }>) {
  const sent: { url: string; init: HttpRequest }[] = []
  const http = workspaceHttp({
    origin: 'https://ws.example/page',
    base: { http: '/gateway' },
    fetch: async (url, init) => {
      sent.push({ url, init })
      const answer = answers[new URL(url).pathname] ?? { status: 404 }
      const text = answer.body === undefined ? '' : JSON.stringify(answer.body)
      return { ok: answer.status < 300, status: answer.status, headers: { get: () => null }, body: null, text: async () => text }
    },
  })
  return { http, sent }
}

test('the page session methods send declared routes with the cookie and read typed answers', async () => {
  const { http, sent } = host({
    '/gateway/auth/session': { status: 200, body: { authenticated: true } },
    '/gateway/auth/login': { status: 200, body: { ok: true } },
    '/gateway/auth/logout': { status: 200 },
  })
  assert.equal(await http.signedIn(), true)
  assert.equal(await http.login('secret'), 'signed-in')
  await http.logout()
  assert.deepEqual(sent.map(({ url, init }) => [url, init.method, init.credentials, init.cache]), [
    ['https://ws.example/gateway/auth/session', 'GET', 'same-origin', 'no-store'],
    ['https://ws.example/gateway/auth/login', 'POST', 'same-origin', 'no-store'],
    ['https://ws.example/gateway/auth/logout', 'POST', 'same-origin', 'no-store'],
  ])
  assert.equal(sent[1].init.body, '{"token":"secret"}')
})

test('a refused or throttled sign-in and a missing preview are answers the page can show', async () => {
  const refused = host({ '/gateway/auth/login': { status: 401 } })
  assert.equal(await refused.http.login('wrong'), 'refused')
  const throttled = host({ '/gateway/auth/login': { status: 429 } })
  assert.equal(await throttled.http.login('again'), 'throttled')
  await assert.rejects(refused.http.previewState(), /Preview is not configured/)
  const silent = host({ '/gateway/auth/session': { status: 503 }, '/gateway/auth/login': { status: 503 } })
  assert.equal(await silent.http.login('right'), 'unavailable')
  await assert.rejects(silent.http.signedIn(), BridgeServerSilent)
  await assert.rejects(host({ '/gateway/auth/session': { status: 400 } }).http.signedIn(), /Session unavailable/)
  await assert.rejects(host({ '/gateway/auth/logout': { status: 403 } }).http.logout(), /Sign-out failed/)
})