import { TextArea } from '../../ui/Field'
import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { showToast } from '../../../signals/toasts'
import { Button } from '../../ui/Button'
import { PanelError } from '../../ui/PanelError'
import { errorText, ownErrors } from '../../../lib/own-errors'

/** Mounted only while this token's connection settings are current. */
export function BasePromptEditor(): JSX.Element {
  const bridge = useBridge()
  const [prompt, setPrompt] = useState<string | null>(null)
  const [saved, setSaved] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setFailed(null)
    ownErrors(bridge).getBasePrompt().then(text => {
      if (typeof text !== 'string') throw new Error('The host sent no prompt.')
      if (active) setPrompt(text)
    }).catch((error) => { if (active) setFailed(errorText(error)) })
    return () => { active = false }
  }, [bridge, attempt])

  async function save(): Promise<void> {
    if (prompt === null || saving) return
    setSaving(true)
    setSaved(null)
    try {
      if (!await ownErrors(bridge).setBasePrompt(prompt)) throw new Error('The host did not confirm it.')
      setSaved(prompt)
    } catch (error) {
      showToast({ type: 'error', title: 'Base prompt not saved', message: errorText(error) })
    } finally {
      setSaving(false)
    }
  }

  if (failed) return <PanelError message={failed} onRetry={() => setAttempt(n => n + 1)} />
  // The field is there from the start: the settings below keep their place.
  const loading = prompt === null
  return (
    <>
      <TextArea
        aria-label="Base prompt"
        aria-busy={loading}
        disabled={loading}
        value={prompt ?? ''}
        placeholder={loading ? '' : 'e.g. Always answer in Russian. Prefer podman over docker.'}
        rows={6}
        onInput={(e) => setPrompt(e.currentTarget.value)}
        style="font-family:var(--font-mono);font-size:var(--fs-code)"
      />
      <div style="display:flex;align-items:center;gap:10px;padding-top:8px">
        <Button disabled={saving || loading} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
        <span role="status" style="font-size:var(--fs-sm);color:var(--accent-green)">{!loading && saved === prompt ? 'Saved' : ''}</span>
      </div>
    </>
  )
}
