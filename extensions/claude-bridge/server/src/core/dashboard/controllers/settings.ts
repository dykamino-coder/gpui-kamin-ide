// ============================================================================
// Dashboard proxy settings endpoints
// ============================================================================

import { githubReleaseBase } from '@kamin/bridge-contracts/download-mirror'
import fs from 'node:fs'
import type { Hono } from 'hono'
import {
  getEditableSettings,
  getProxySettings,
  setSetting,
  saveCaCert,
  resetSettings,
  getSetting,
  type SettingKey,
} from '../../config/settings'
import { denyApiToken } from '../authz'
import { caCertificates } from '../../config/ca-certificate'

export function registerSettingsRoutes(api: Hono): void {
  // GET /api/dashboard/proxy-settings -- all editable settings
  api.get('/api/dashboard/proxy-settings', (c) => {
    return c.json(getEditableSettings())
  })

  // PUT /api/dashboard/proxy-settings -- update editable settings.
  // Admin-only: this rewrites the global upstream proxy (httpProxy/httpsProxy)
  // that ALL users' /v1/messages traffic flows through — a per-user API token
  // must never be able to redirect everyone's Anthropic credentials + prompts.
  api.put('/api/dashboard/proxy-settings', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    let body: Record<string, string | number | boolean | null>
    try {
      body = (await c.req.json()) as Record<string, string | number | boolean | null>
    } catch {
      return c.json({ error: 'Invalid JSON body' }, 400)
    }
    const validKeys: SettingKey[] = [
      'httpProxy',
      'httpsProxy',
      'noProxy',
      'caCert',
      'logLevel',
      'maxRequests',
      'githubReleasesMirror',
    ]
    // Awaited: the answer is the stored state, and a rejected value (an
    // unreadable CA file) is an error for the caller, not an unhandled
    // rejection behind a 200 that still shows the old values.
    try {
      if ('githubReleasesMirror' in body) body.githubReleasesMirror = githubReleaseBase(body.githubReleasesMirror)
      for (const key of validKeys) {
        if (key in body) {
          const val = body[key]
          await setSetting(key, val === null || val === '' ? null : String(val))
        }
      }
    } catch (error) {
      return c.json({ error: (error as Error).message, ...getEditableSettings() }, 400)
    }
    return c.json(getEditableSettings())
  })

  // DELETE /api/dashboard/proxy-settings -- reset all settings to defaults
  api.delete('/api/dashboard/proxy-settings', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    await resetSettings()
    return c.json(getEditableSettings())
  })

  // POST /api/dashboard/proxy-settings/cert -- a corporate CA as an uploaded file
  // (`cert`) or pasted text (`pem`). Admin-only: it changes TLS trust for the
  // whole proxy. Only a current CA certificate is stored.
  api.post('/api/dashboard/proxy-settings/cert', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const formData = await c.req.formData()
    const file = formData.get('cert')
    const pasted = formData.get('pem')
    if (!(file instanceof File) && (typeof pasted !== 'string' || !pasted.trim()))
      return c.json({ error: 'No certificate provided: upload a file or paste its text' }, 400)
    try {
      const content = file instanceof File ? Buffer.from(await file.arrayBuffer()) : String(pasted)
      const { pem, certificates } = caCertificates(content)
      const path = await saveCaCert(file instanceof File ? file.name : 'pasted-ca.pem', Buffer.from(pem))
      return c.json({ path, certificates, ...getProxySettings() })
    } catch (error) {
      return c.json({ error: (error as Error).message }, 400)
    }
  })

  // GET /api/dashboard/proxy-settings/cert -- what the stored CA file holds.
  api.get('/api/dashboard/proxy-settings/cert', (c) => {
    const path = getSetting('caCert') || null
    if (!path) return c.json({ path, certificates: [] })
    try {
      return c.json({ path, certificates: caCertificates(fs.readFileSync(path)).certificates })
    } catch (error) {
      return c.json({ path, certificates: [], error: (error as Error).message })
    }
  })
}
