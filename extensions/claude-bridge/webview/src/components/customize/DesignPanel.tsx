// Real web controls in both Customize hosts. Demos never send a Bridge request.
import { useEffect, useState } from 'preact/hooks'
import { Button } from '../ui/Button'
import { Field, TextInput } from '../ui/Field'
import { PanelTabs } from '../ui/PanelTabs'
import { Switch } from '../ui/Switch'
import { EmptyState } from '../ui/EmptyState'
import { ListSkeleton } from '../ui/ListSkeleton'
import { PanelError } from '../ui/PanelError'
import styles from './DesignPanel.module.css'

const tokens = [
  '--bg-base', '--bg-raised', '--text-primary', '--text-secondary',
  '--accent-primary', '--accent-action', '--accent-action-hover', '--accent-action-fg',
  '--accent-red', '--control-border', '--fs-xs', '--fs-sm', '--fs-md', '--fs-lg', '--fs-xl',
  '--motion-fast', '--motion-normal', '--motion-fold', '--ease-enter',
]

function Palette({ filter }: { filter: string }) {
  const [values, setValues] = useState<Record<string, string>>({})
  useEffect(() => {
    const read = () => {
      const style = getComputedStyle(document.body)
      setValues(Object.fromEntries(tokens.map(name => [name, style.getPropertyValue(name).trim()])))
    }
    const watch = new MutationObserver(read)
    for (const target of [document.documentElement, document.body]) watch.observe(target, { attributes: true })
    watch.observe(document.head, { childList: true, characterData: true, subtree: true })
    read()
    return () => watch.disconnect()
  }, [])
  return <dl class={styles.tokens}>
    {tokens.filter(name => !filter || name.includes(filter) || 'tokens'.includes(filter)).map(name =>
      <div key={name}>
        <dt>{name}</dt>
        <dd>
          {/^(--bg-|--accent-|--text-|--control-)/.test(name) &&
            <i style={{ backgroundColor: 'var(' + name + ')' }} aria-hidden="true" />}
          {values[name] || 'Inherited'}
        </dd>
      </div>)}
  </dl>
}

function Feedback() {
  const [status, setStatus] = useState('Empty')
  return <>
    <PanelTabs label="List state" tabs={['Empty', 'Error', 'Loading'].map(key => ({ key, label: key }))}
      active={status} onChange={setStatus} />
    {status === 'Empty' && <EmptyState title="No items" hint="Choose a state to preview it." />}
    {status === 'Error' && <PanelError message="Could not load items" onRetry={() => setStatus('Empty')} />}
    {status === 'Loading' && <ListSkeleton rows={2} />}
  </>
}

function Controls() {
  const [enabled, setEnabled] = useState(true)
  const [value, setValue] = useState('KBridge Chat')
  const [action, setAction] = useState('Choose an action to preview its response.')
  return <>
    <Switch checked={enabled} onChange={setEnabled} label="Enable controls"
      description="The thumb slides and the track takes the active accent." />
    <Field label="Display name" htmlFor="sample-name" hint="Clear the field to see a validation error."
      error={!value.trim() && 'Enter a name'}>
      <TextInput id="sample-name" value={value} disabled={!enabled}
        onInput={event => setValue(event.currentTarget.value)} />
    </Field>
    <div class={styles.actions}>
      {(['primary', 'secondary', 'danger', 'ghost'] as const).map((variant, index) =>
        <Button key={variant} variant={variant} disabled={!enabled}
          onClick={() => setAction('Pressed ' + variant + ' button.')}>
          {['Save', 'Cancel', 'Delete', 'Details'][index]}
        </Button>)}
    </div>
    <p role="status">{action}</p>
  </>
}

const groups = ['Controls', 'Feedback', 'Tokens']
export function DesignPanel() {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(groups[0]!)
  const filter = query.trim().toLowerCase()
  const examples = [
    { name: 'Controls', hint: 'Button, field, switch and segmented tabs. Hover or focus a control to see its state.', body: <Controls /> },
    { name: 'Feedback', hint: 'Empty, error and loading. Only the visible loading sample runs a shimmer.', body: <Feedback /> },
    { name: 'Tokens', hint: 'Active theme, type scale and motion timing.', body: <Palette filter={tokens.some(t => t.includes(filter)) ? filter : ''} /> },
  ].filter(({ name, hint }) => filter
    ? (name + ' ' + hint).toLowerCase().includes(filter) || (name === 'Tokens' && tokens.some(t => t.includes(filter)))
    : name === active)
  return <div class={styles.page}>
    <TextInput type="search" aria-label="Find components or tokens" placeholder="Find components or tokens"
      value={query} onInput={event => setQuery(event.currentTarget.value)} />
    <PanelTabs label="Component group" tabs={groups.map(key => ({ key, label: key }))} active={filter ? '' : active}
      onChange={key => { setActive(key); setQuery('') }} />
    {examples.map(({ name, hint, body }) => <section class={styles.sample} key={name}>
      <h3>{name}</h3>
      <p>{hint}</p>
      {body}
    </section>)}
    {!examples.length && <EmptyState title="No matches" />}
  </div>
}
