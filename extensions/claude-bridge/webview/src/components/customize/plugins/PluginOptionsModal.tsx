import field from '@kamin/bridge-ui/Field.module.css'
import { useDialogSave } from '../../ui/useDialogSave'
import { Modal } from '../../ui/Modal'
import { Field, Select, TextInput, TextArea } from '../../ui/Field'
import { Switch } from '../../ui/Switch'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { usePluginFeedback } from './PluginFeedback'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import styles from './PluginOptionsModal.module.css'
import { PanelError } from '../../ui/PanelError'
import { errorText, ownErrors } from '../../../lib/own-errors'

interface Props {
  pluginId: string  // "name@marketplace"
  pluginName: string
  onClose: () => void
  onSaved?: () => void
}

// Mirrors `McpbUserConfigurationOption` in CLI; only the keys we actually
// surface in the form are listed — anything richer (multiple choice with
// labels, numeric ranges, regex validation) is rendered as a plain text
// input and left to plugin-side validation.
interface OptionSchema {
  type?: 'string' | 'number' | 'boolean' | 'directory' | 'file'
  description?: string
  required?: boolean
  sensitive?: boolean
  default?: unknown
  enum?: string[]
  min?: number
  max?: number
  multiple?: boolean
}

export function PluginOptionsModal({ pluginId, pluginName, onClose, onSaved }: Props): JSX.Element {
  const bridge = useBridge()
  const confirm = usePluginFeedback()
  const [schema, setSchema] = useState<Record<string, OptionSchema>>({})
  const initial = useRef<Record<string, unknown>>({})
  const [values, setValues] = useState<Record<string, unknown>>({})
  const [sensitiveKeys, setSensitiveKeys] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState<string | null>(null)
  const [retry, setRetry] = useState(0)
  const { saving, submit } = useDialogSave(message => showToast({ type: 'error', title: pluginName, message }))

  useEffect(() => {
    let active = true
    setLoading(true)
    setLoadFailed(null)
    ownErrors(bridge).getPluginOptionsSchema(pluginId).then(({ schema, values, sensitiveKeys }) => {
      if (!active) return
      setSchema(schema ?? {})
      // Prefill with saved non-sensitive values, then fall back to defaults
      // from the schema. Sensitive ones show as blank with a placeholder —
      // empty submit means "don't touch the existing secret".
      const merged: Record<string, unknown> = {}
      for (const [k, s] of Object.entries(schema ?? {})) {
        if (k in (values ?? {})) merged[k] = values[k]
        else if ((s as OptionSchema)?.default !== undefined) merged[k] = (s as OptionSchema).default
      }
      initial.current = merged
      setValues(merged)
      setSensitiveKeys(new Set(sensitiveKeys ?? []))
      setLoading(false)
    }).catch((error) => {
      if (active) { setLoading(false); setLoadFailed(errorText(error)) }
    })
    return () => { active = false }
  }, [pluginId, retry])

  function updateValue(key: string, v: unknown): void {
    setValues(prev => ({ ...prev, [key]: v }))
  }

  async function handleSave(): Promise<void> {
    // Validate required fields (sensitive fields skip check if empty — means
    // keep existing secret).
    const missing: string[] = []
    for (const [k, s] of Object.entries(schema)) {
      if (!s.required) continue
      const v = values[k]
      const isSensitive = sensitiveKeys.has(k)
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
      if (empty && !isSensitive) missing.push(k)
    }
    if (missing.length > 0) {
      showToast({ type: 'error', title: pluginName, message: `Required: ${missing.join(', ')}` })
      return
    }

    // Remove empty sensitive fields from payload — backend treats missing
    // sensitive keys as "leave untouched". Empty sensitive = user cleared
    // the field → we'd overwrite with empty → surprise secret loss.
    const payload: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(values)) {
      if (sensitiveKeys.has(k) && (v === '' || v === undefined)) continue
      payload[k] = v
    }

    return submit(() => ownErrors(bridge).savePluginOptions(pluginId, payload), result => {
      if (!result?.ok) throw new Error('Could not save plugin options')
      confirm(`${pluginName} · Options saved${result.restartRequired ? '. Reopen existing chats to apply.' : ''}`)
      onSaved?.()
      onClose()
    })
  }

  function renderField(key: string, s: OptionSchema): JSX.Element {
    const v = values[key]
    const isSensitive = sensitiveKeys.has(key) || s.sensitive === true
    const placeholder =
      isSensitive && !v ? '•••••••• (saved — leave empty to keep)' :
      s.default !== undefined ? `default: ${String(s.default)}` :
      ''

    if (Array.isArray(s.enum) && s.enum.length > 0) {
      return (
        <Select
          value={String(v ?? '')}
          onChange={e => updateValue(key, e.currentTarget.value)}
          options={[{ value: '', label: '—' }, ...s.enum]}
        />
      )
    }
    if (s.type === 'number') {
      return (
        <TextInput
          type="number"
          value={v as number | string | undefined ?? ''}
          placeholder={placeholder}
          min={s.min}
          max={s.max}
          onInput={(e) => {
            const raw = (e.target as HTMLInputElement).value
            updateValue(key, raw === '' ? null : Number(raw))
          }}
        />
      )
    }
    if (s.type === 'string' && s.multiple) {
      return (
        <TextArea
          value={Array.isArray(v) ? v.join('\n') : ''}
          placeholder="one value per line"
          onInput={(e) => updateValue(key, (e.target as HTMLTextAreaElement).value.split('\n').map(item => item.trim()).filter(Boolean))}
        />
      )
    }
    return (
      <TextInput
        {...(isSensitive ? { type: 'password' as const } : { type: 'text' as const })}
        value={typeof v === 'string' || typeof v === 'number' ? String(v) : ''}
        placeholder={placeholder}
        onInput={(e) => updateValue(key, (e.target as HTMLInputElement).value)}
      />
    )
  }

  const entries = Object.entries(schema)
  const dirty = entries.some(([key, field]) => {
    const before = initial.current[key]
    const after = values[key]
    if (before === after) return false
    if (field.type === 'boolean') return Boolean(before) !== Boolean(after)
    if (field.multiple) return JSON.stringify(before ?? []) !== JSON.stringify(after ?? [])
    return String(before ?? '') !== String(after ?? '')
  })

  return (
    <Modal title={pluginName + ' — configuration'} onClose={onClose} busy={saving} dirty={dirty}
      footer={<>
        <Button onClick={onClose} disabled={saving}>Cancel</Button>
        <Button variant="primary" onClick={handleSave} disabled={saving || loading || !!loadFailed || entries.length === 0}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </>}>
      {loading && <div class={styles.empty}>Loading schema…</div>}
      {loadFailed && <PanelError message={loadFailed} onRetry={() => setRetry(n => n + 1)} />}
      {!loading && !loadFailed && entries.length === 0 && (
        <div class={styles.empty}>This plugin does not declare any user-configurable options.</div>
      )}
      {!loading && !loadFailed && entries.length > 0 && (
        <div class={styles.body}>
          {entries.map(([key, s]) => {
            const lock = (sensitiveKeys.has(key) || s.sensitive) && <i class="fas fa-lock" title="Stored in credentials.json" />
            if (s.type === 'boolean') {
              return <Switch key={key} checked={Boolean(values[key])} onChange={value => updateValue(key, value)}
                label={<>{key}{s.required && <span class={field.required} aria-hidden="true">*</span>} {lock}</>}
                description={s.description} />
            }
            return (
              <Field key={key} label={key} required={s.required} hint={lock ? <>{lock} {s.description}</> : s.description}>
                {renderField(key, s)}
              </Field>
            )
          })}
        </div>
      )}
    </Modal>
  )
}
