import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { isBrowserHost } from '../../../lib/webview-api'
import { Field } from '../../ui/Field'
import { Button } from '../../ui/Button'
import styles from './AddSkillForm.module.css'
import { ownErrors } from '../../../lib/own-errors'

interface Props {
  onCancel: () => void
  onSaved: () => void
}

export function AddSkillForm({ onCancel, onSaved }: Props): JSX.Element {
  const bridge = useBridge()
  const [name, setName] = useState('')
  const [skillContent, setSkillContent] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  async function handleCreate(): Promise<void> {
    if (saving || !name.trim() || !skillContent.trim()) return
    setError(null)
    setSaving(true)
    try {
      await ownErrors(bridge).createSkill(name, skillContent)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return
    } finally {
      setSaving(false)
    }
    setName('')
    setSkillContent('')
    onSaved()
  }

  return (
    <div class={styles.form}>
      <div class={styles.header}>
        <h2>New Skill</h2>
      </div>
      <div class={styles.section}>
        {isBrowserHost() && <p>Creates a skill in the workspace container: the current project's .claude/skills directory, or ~/.kbridge/skills when no project is open.</p>}
        <Field label="Skill name (invoked as /name)" required error={error}>
          <input
            class={styles.input}
            type="text"
            placeholder="e.g. review-code"
            value={name}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
          />
        </Field>
        <Field label="Instructions (markdown)" required>
          <textarea
            class={styles.textarea}
            rows={6}
            placeholder="Describe what this skill should do..."
            value={skillContent}
            onInput={(e) => setSkillContent((e.target as HTMLTextAreaElement).value)}
          />
        </Field>
        <div class={styles.buttons}>
          <Button variant="primary" class={styles.grow} disabled={saving || !name.trim() || !skillContent.trim()} onClick={handleCreate}>{saving ? 'Creating…' : 'Create'}</Button>
          <Button variant="secondary" class={styles.grow} disabled={saving} onClick={onCancel}>Cancel</Button>
        </div>
      </div>
    </div>
  )
}
