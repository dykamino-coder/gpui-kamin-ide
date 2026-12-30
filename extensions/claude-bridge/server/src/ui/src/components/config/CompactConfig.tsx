import { action, field } from '../shared/controls'
import { githubReleaseBase } from '@kamin/bridge-contracts/download-mirror'
import { DownloadMirrors } from './DownloadMirrors'
import { useEffect } from 'preact/hooks'
import { useSignal } from '@preact/signals'
import { api } from '../../services/api-client'
import type { ProxySettings } from '../../services/api-client'
import { Card } from '../shared'
import { messageOf } from '../../utils/formatters'
import { serverStatus } from '../../signals/server'
import type { ServerConfig } from '../../types'
import styles from './CompactConfig.module.css'
import { CaCertificateField } from './CaCertificateField'
import { changedSettings, hasConflict, networkChanged } from './settings-edit'

export function CompactConfig() {
  const config = useSignal<ServerConfig | null>(null)
  const settingsForm = useSignal<ProxySettings | null>(null)
  const savedSettings = useSignal<ProxySettings | null>(null)
  const saving = useSignal(false)
  const saved = useSignal(false)
  const error = useSignal('')
  const restart = useSignal(false)

  useEffect(() => {
    Promise.all([api.getConfig(), api.getProxySettings()])
      .then(([server, settings]) => {
        config.value = server
        settingsForm.value = savedSettings.value = settings
      })
      .catch(() => {
        error.value = 'Could not load settings. Reload this page to try again.'
      })
  }, [])

  const c = config.value
  const form = settingsForm.value
  if (!c)
    return error.value ? (
      <p role="alert" class={field.error}>
        {error.value}
      </p>
    ) : null

  const host = typeof window !== 'undefined' ? window.location.host : `${c.host}:${c.port}`

  const changed = form && savedSettings.value ? changedSettings(savedSettings.value, form) : {}
  function updateForm(patch: Partial<ProxySettings>) {
    if (!settingsForm.value) return
    saved.value = false
    settingsForm.value = { ...settingsForm.value, ...patch }
  }

  function fieldClass(key: keyof ProxySettings): string {
    return key in changed ? `${field.input} ${styles.dirty}` : field.input
  }

  async function save(reset = false) {
    const base = savedSettings.value
    if (!form || !base || saving.value) return
    if (!reset && 'githubReleasesMirror' in changed) {
      try {
        changed.githubReleasesMirror = githubReleaseBase(changed.githubReleasesMirror)
      } catch (e) {
        saved.value = false
        error.value = (e as Error).message
        return
      }
    }
    saving.value = true
    saved.value = false
    error.value = ''
    try {
      const current = await api.getProxySettings()
      if (hasConflict(base, current, reset ? null : changed)) {
        error.value = 'Settings changed in another session. Reload this page and review the new values before saving.'
        return
      }
      const result = reset ? await api.resetProxySettings() : await api.updateProxySettings(changed)
      if (networkChanged(current, result)) restart.value = true
      settingsForm.value = savedSettings.value = result
      saved.value = true
      const notRead = (failure: unknown) => (error.value = `Saved, but not read again: ${messageOf(failure)}`)
      api
        .getConfig()
        .then((value) => {
          config.value = value
        })
        .catch(notRead)
      api
        .getStatus()
        .then((value) => {
          serverStatus.value = value
        })
        .catch(notRead)
    } catch {
      error.value = reset
        ? 'Could not confirm the reset. Reload and check the current settings.'
        : 'Could not confirm the save. Check your connection and reload to verify the settings.'
    } finally {
      saving.value = false
    }
  }

  return (
    <div class={styles.grid}>
      <div class={styles.leftCol}>
        <Card className={styles.section}>
          <h4 class={styles.sectionTitle}>
            <i class="fa-solid fa-gear" /> Server
          </h4>
          <div class={styles.configGrid}>
            <div class={styles.configItem}>
              <span class={styles.configLabel}>Host</span>
              <code class={styles.configValue}>{host}</code>
            </div>
            <div class={styles.configItem}>
              <span class={styles.configLabel}>Mode</span>
              <code class={styles.configValue}>PTY</code>
            </div>
          </div>
        </Card>
      </div>

      {form && (
        <Card className={styles.section}>
          <h4 class={styles.sectionTitle}>
            <i class="fa-solid fa-sliders" /> Settings
          </h4>
          <fieldset class={styles.editable} disabled={saving.value}>
            <div class={styles.settingsGrid}>
              <div class={field.field}>
                <label class={field.label} for="config-logLevel">
                  Log Level
                </label>
                <select
                  id="config-logLevel"
                  class={fieldClass('logLevel')}
                  value={form.logLevel}
                  onChange={(e) => updateForm({ logLevel: (e.target as HTMLSelectElement).value })}
                >
                  <option value="error">error</option>
                  <option value="warn">warn</option>
                  <option value="info">info</option>
                  <option value="debug">debug</option>
                  <option value="verbose">verbose</option>
                </select>
              </div>
              <div class={field.field}>
                <label class={field.label} for="config-maxRequests">
                  DB Max Requests
                </label>
                <input
                  id="config-maxRequests"
                  class={fieldClass('maxRequests')}
                  type="number"
                  min="100"
                  step="100"
                  value={form.maxRequests}
                  onInput={(e) => updateForm({ maxRequests: parseInt((e.target as HTMLInputElement).value) || 1000 })}
                />
              </div>
            </div>

            {/* Network / Proxy */}
            <h4 class={`${styles.sectionTitle} ${styles.subTitle}`}>
              <i class="fa-solid fa-shield-halved" /> Network / Proxy
            </h4>
            <div class={styles.proxyForm}>
              <div class={field.field}>
                <label class={field.label} for="config-httpProxy">
                  HTTP Proxy
                </label>
                <input
                  id="config-httpProxy"
                  class={fieldClass('httpProxy')}
                  type="text"
                  placeholder="http://proxy:8080"
                  value={form.httpProxy || ''}
                  onInput={(e) => updateForm({ httpProxy: (e.target as HTMLInputElement).value || null })}
                />
              </div>
              <div class={field.field}>
                <label class={field.label} for="config-httpsProxy">
                  HTTPS Proxy
                </label>
                <input
                  id="config-httpsProxy"
                  class={fieldClass('httpsProxy')}
                  type="text"
                  placeholder="http://proxy:8080"
                  value={form.httpsProxy || ''}
                  onInput={(e) => updateForm({ httpsProxy: (e.target as HTMLInputElement).value || null })}
                />
              </div>
              <div class={field.field}>
                <label class={field.label} for="config-noProxy">
                  NO_PROXY
                </label>
                <input
                  id="config-noProxy"
                  class={fieldClass('noProxy')}
                  type="text"
                  placeholder="127.0.0.1,localhost,::1"
                  value={form.noProxy || ''}
                  onInput={(e) => updateForm({ noProxy: (e.target as HTMLInputElement).value || null })}
                />
              </div>
              <CaCertificateField
                caCert={form.caCert}
                onStored={(result) => {
                  const caCert = result.caCert
                  settingsForm.value = { ...settingsForm.value!, caCert }
                  savedSettings.value = { ...savedSettings.value!, caCert }
                  restart.value = true
                  saved.value = false
                }}
                onClear={() => updateForm({ caCert: null })}
              />
            </div>
            <DownloadMirrors
              value={form.githubReleasesMirror}
              dirty={'githubReleasesMirror' in changed}
              onChange={(githubReleasesMirror) => updateForm({ githubReleasesMirror })}
            />
          </fieldset>
          <p role="status" class={restart.value ? styles.restartNotice : field.hint}>
            {restart.value ? 'Network settings saved. ' : ''}
            Running sessions can keep their previous proxy. Restart Bridge to apply proxy changes to everyone. This
            interrupts active sessions.
          </p>
          {error.value && (
            <p class={field.error} role="alert">
              {error.value}
            </p>
          )}
          <div class={styles.proxyActions}>
            <button
              class={action.primary}
              disabled={saving.value || !Object.keys(changed).length}
              onClick={() => save()}
            >
              {saving.value ? (
                <>
                  <i class="fa-solid fa-spinner fa-spin" /> Saving...
                </>
              ) : saved.value ? (
                <>
                  <i class="fa-solid fa-check" /> Saved
                </>
              ) : (
                <>
                  <i class="fa-solid fa-floppy-disk" /> Save
                </>
              )}
            </button>
            <button class={action.secondary} disabled={saving.value} onClick={() => save(true)}>
              <i class="fa-solid fa-rotate-left" /> Reset to Defaults
            </button>
          </div>
        </Card>
      )}
    </div>
  )
}
