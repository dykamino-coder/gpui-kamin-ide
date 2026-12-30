// Local previews use the controls, theme and keyboard handling of the active page.
import { useState } from 'preact/hooks'
import { TextInput } from '../ui/Field'
import { PanelTabs } from '../ui/PanelTabs'
import { EmptyState } from '../ui/EmptyState'
import { Choices, Controls, Feedback } from './DesignSamples'
import { Palette, usePalette } from './DesignPalette'
import styles from './DesignPanel.module.css'

const groups = ['Controls', 'Choices', 'Feedback', 'Tokens'].map(key => ({ key, label: key }))

export function DesignPanel() {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState('Controls')
  const filter = query.trim().toLowerCase()
  const tokens = usePalette(!!filter || active === 'Tokens', filter)
  const examples = [
    { name: 'Controls', hint: 'Try the switch, edit the field or press a button. Switch off to preview disabled actions.',
      tags: 'primary secondary danger ghost icon checkbox mixed error', body: <Controls /> },
    { name: 'Choices', hint: 'Open the menu or dialog. Escape returns focus to the control that opened it.',
      tags: 'field select dropdown modal text area textarea focus', body: <Choices /> },
    { name: 'Feedback', hint: 'Choose an empty list, an error or a loading preview. Choose Loading again to replay it.',
      tags: 'placeholder skeleton shimmer retry', body: <Feedback /> },
    { name: 'Tokens', hint: 'Values from the active theme and interface scale.',
      tags: '', body: <Palette groups={tokens} /> },
  ].filter(({ name, hint, tags }) => !filter ? name === active
    : name === 'Tokens' ? tokens.length > 0 : [name, hint, tags].join(' ').toLowerCase().includes(filter))
  return <div class={styles.page}>
    <TextInput type="search" aria-label="Find components or tokens" placeholder="Find components or tokens"
      value={query} onInput={event => setQuery(event.currentTarget.value)} />
    <PanelTabs wrap label="Component group" tabs={groups} active={filter ? '' : active}
      onChange={key => { setActive(key); setQuery('') }} />
    {examples.map(({ name, hint, body }) => <section class={styles.sample} key={name}>
      <h3>{name}</h3>
      <p>{hint}</p>
      {body}
    </section>)}
    {!examples.length && <EmptyState title="No matches" />}
  </div>
}
