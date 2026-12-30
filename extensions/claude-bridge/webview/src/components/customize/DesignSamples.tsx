// Use production controls. No session, file, permission or server is touched.
import { useState } from 'preact/hooks'
import { Button } from '../ui/Button'
import { ChoiceInput, Field, TextArea, TextInput } from '../ui/Field'
import { Modal } from '../ui/Modal'
import { PanelTabs } from '../ui/PanelTabs'
import { Switch } from '../ui/Switch'
import { EmptyState } from '../ui/EmptyState'
import { ListSkeleton } from '../ui/ListSkeleton'
import { PanelError } from '../ui/PanelError'
import { FormSelect } from './hooks/FormSelect'
import styles from './DesignPanel.module.css'

const states = ['Empty', 'Error', 'Loading'].map(key => ({ key, label: key }))

export function Feedback() {
  const [status, setStatus] = useState('Empty')
  const [cycle, replay] = useState(0)
  return <>
    <PanelTabs label="List state" tabs={states} active={status}
      onChange={key => { setStatus(key); replay(n => n + 1) }} />
    {status === 'Empty' && <EmptyState title="No items" hint="Choose a state to preview it." />}
    {status === 'Error' && <PanelError message="No connection" onRetry={() => setStatus('Empty')} />}
    {status === 'Loading' && <div class={styles.preview} key={cycle}><ListSkeleton rows={2} /></div>}
  </>
}

export function Choices() {
  const [choice, select] = useState('Local')
  const [open, show] = useState(false)
  const [value, edit] = useState('')
  const [saved, save] = useState('')
  return <>
    <FormSelect label="Destination" value={choice} onChange={select}
      hint="Use the arrow keys to browse, Enter to choose or Escape to keep your choice."
      options={[
        { value: 'Local', label: 'Local', icon: 'fa-terminal', description: 'This computer' },
        { value: 'Remote', label: 'Remote', icon: 'fa-cloud', description: 'A connected server' },
        { value: 'Ask', label: 'Ask', icon: 'fa-comment', description: 'Choose each time' },
      ]} />
    <div class={styles.actions}>
      <Button onClick={() => { edit(saved); show(true) }}>Open dialog</Button>
      <span role="status">{saved}</span>
    </div>
    {open && <Modal title="Edit a note" size="sm" onClose={() => show(false)} footer={<>
      <Button variant="ghost" onClick={() => show(false)}>Cancel</Button>
      <Button variant="primary" onClick={() => { save(value); show(false) }}>Apply</Button>
    </>}>
      <Field label="Note" hint="This preview stays on the Design page.">
        <TextArea rows={3} value={value} onInput={event => edit(event.currentTarget.value)} />
      </Field>
    </Modal>}
  </>
}

export function Controls() {
  const [enabled, setEnabled] = useState(true)
  const [value, setValue] = useState('KBridge Chat')
  const [action, setAction] = useState('Choose an action to preview its response.')
  const [mixed, setMixed] = useState<boolean | null>(null)
  return <>
    <Switch checked={enabled} onChange={setEnabled} label="Enable controls"
      description="The thumb slides and the track takes the active accent." />
    <Field label="Display name" htmlFor="sample-name" hint="Clear the field to see a validation error."
      error={!value.trim() && 'Enter a name'}>
      <TextInput id="sample-name" value={value} disabled={!enabled}
        onInput={event => setValue(event.currentTarget.value)} />
    </Field>
    <Field label="Include all" hint="A dash means that only some items are selected.">
      <ChoiceInput mixed={mixed === null} disabled={!enabled} checked={mixed === true}
        onChange={event => setMixed(event.currentTarget.checked)} />
    </Field>
    <div class={styles.actions}>
      {(['primary', 'secondary', 'danger', 'ghost'] as const).map((variant, index) =>
        <Button key={variant} variant={variant} disabled={!enabled}
          onClick={() => setAction('Pressed ' + variant + ' button.')}>
          {['Save', 'Cancel', 'Delete', 'Details'][index]}
        </Button>)}
      <Button size="icon" title="Reset sample" icon="fa-rotate" disabled={!enabled}
        onClick={() => { setValue('KBridge Chat'); setMixed(null); setAction('Preview reset.') }} />
    </div>
    <p role="status">{action}</p>
  </>
}
