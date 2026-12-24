import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'

// The proxy-settings routes answer with the stored state. They used to fire the
// async store writes without waiting: a PUT answered with the old values, a
// rejected CA path became an unhandled rejection behind a 200, and the cert
// upload answered `path: {}` (a Promise).

const store = vi.hoisted(() => {
  const values: Record<string, string | null> = { httpsProxy: 'http://old:1', caCert: null }
  const later = () => new Promise((r) => setTimeout(r, 5))
  return {
    values,
    setSetting: vi.fn(async (key: string, value: string | null) => {
      await later()
      if (key === 'caCert' && value === '/missing.pem') throw new Error('CA certificate not readable: /missing.pem')
      values[key] = value
    }),
    resetSettings: vi.fn(async () => {
      await later()
      for (const key of Object.keys(values)) values[key] = null
    }),
    saveCaCert: vi.fn(async (name: string) => {
      await later()
      values.caCert = `/data/certs/${name}`
      return `/data/certs/${name}`
    }),
  }
})

vi.mock('../../config/settings', () => ({
  setSetting: store.setSetting,
  resetSettings: store.resetSettings,
  saveCaCert: store.saveCaCert,
  getEditableSettings: () => ({ ...store.values }),
  getProxySettings: () => ({ ...store.values }),
  getSetting: (key: string) => store.values[key] ?? '',
}))
// Parsing is ca-certificate.test.ts's subject; here only its verdict matters.
const info = { subject: 'Corp Root', issuer: 'Corp Root', validFrom: 'a', validTo: 'b', fingerprint: 'f' }
vi.mock('../../config/ca-certificate', () => ({
  caCertificates: (content: Buffer | string) => {
    const text = String(content)
    if (text.includes('site')) throw new Error('"chatgpt.com" is a site certificate, not a CA.')
    return { pem: text, certificates: [info] }
  },
}))
vi.mock('../authz', () => ({ denyApiToken: () => null }))

import { registerSettingsRoutes } from './settings'

function app() {
  const api = new Hono()
  registerSettingsRoutes(api)
  return api
}

const put = (body: unknown) =>
  app().request('/api/dashboard/proxy-settings', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })

describe('proxy settings routes', () => {
  it('stores a normalized mirror and permits clearing it', async () => {
    const saved = await put({ githubReleasesMirror: '  https://MIRROR.example/github  ' })
    expect(await saved.json()).toMatchObject({ githubReleasesMirror: 'https://mirror.example/github/' })
    expect(await (await put({ githubReleasesMirror: '' })).json()).toMatchObject({ githubReleasesMirror: null })
  })

  it.each([
    false,
    42,
    'http://mirror.example',
    'https://user:pass' + '@mirror.example',
    'https://mirror.example?token=private',
    'https://mirror.example/#x',
    'https://mirror.example/%2e%2e',
    'https://mirror.example/a/../b',
    'https://mirror.example/a\\b',
    'https://mirror.example:99999',
    'https://mirror.example/' + 'a'.repeat(2050),
  ])('rejects unsafe mirror input before writing any setting', async (githubReleasesMirror) => {
    store.setSetting.mockClear()
    const result = await put({ githubReleasesMirror, logLevel: 'info' })
    expect(result.status).toBe(400)
    expect(await result.text()).not.toContain('private')
    expect(store.setSetting).not.toHaveBeenCalled()
  })

  it('persists the request-history limit edited in Configuration', async () => {
    const res = await put({ maxRequests: 2500 })
    expect(res.status).toBe(200)
    expect(store.setSetting).toHaveBeenCalledWith('maxRequests', '2500')
    expect(await res.json()).toMatchObject({ maxRequests: '2500' })
  })
  it('answers a PUT with the values just stored', async () => {
    const res = await put({ httpsProxy: 'http://new:2' })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ httpsProxy: 'http://new:2' })
  })

  it('reports a rejected value to the caller', async () => {
    const res = await put({ caCert: '/missing.pem' })
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'CA certificate not readable: /missing.pem', caCert: null })
  })

  it('answers a reset with the defaults', async () => {
    const res = await app().request('/api/dashboard/proxy-settings', { method: 'DELETE' })
    expect(await res.json()).toMatchObject({ httpsProxy: null })
  })

  it('answers a cert upload with the saved path', async () => {
    const form = new FormData()
    form.append('cert', new File(['-----BEGIN CERTIFICATE-----'], 'corp.pem'))
    const res = await app().request('/api/dashboard/proxy-settings/cert', { method: 'POST', body: form })
    expect(await res.json()).toMatchObject({
      path: '/data/certs/corp.pem',
      caCert: '/data/certs/corp.pem',
      certificates: [info],
    })
  })

  it('stores pasted certificate text', async () => {
    const form = new FormData()
    form.append('pem', '-----BEGIN CERTIFICATE-----')
    const res = await app().request('/api/dashboard/proxy-settings/cert', { method: 'POST', body: form })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ path: '/data/certs/pasted-ca.pem', certificates: [info] })
  })

  it('refuses a site certificate with the reason and keeps the stored CA', async () => {
    store.saveCaCert.mockClear()
    const form = new FormData()
    form.append('pem', 'site certificate')
    const res = await app().request('/api/dashboard/proxy-settings/cert', { method: 'POST', body: form })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: '"chatgpt.com" is a site certificate, not a CA.' })
    expect(store.saveCaCert).not.toHaveBeenCalled()
  })
})
