// Client tool guide. The gateway can offer fewer tools in a particular chat.
import { useState } from 'preact/hooks'
import { CLIENT_TOOLS, type ClientToolName } from '@kamin/bridge-contracts/client-tools'
import { offeredByBridge, TOOL_GROUPS, TOOL_GUIDE } from '@kamin/bridge-contracts/tool-guide'
import { BUILTIN_TOOLS, toolQuery } from '../../../../shared/builtin-tools'
import { engines } from '../../../signals/agent'
import { Select, TextInput } from '../../ui/Field'
import styles from './UserTools.module.css'

type Group = keyof typeof TOOL_GROUPS
const groups = Object.keys(TOOL_GROUPS) as Group[]
const icons: Record<Group, string> = {
  files: 'folder', terminal: 'terminal', code: 'code', tasks: 'list',
  chat: 'comment', web: 'globe', extensions: 'puzzle-piece',
}

const needs = {
  always: '', bash: 'Requires Bash', powershell: 'Requires PowerShell',
  shell: 'Requires Bash or PowerShell', git: 'Requires Git', preview: 'Browser workspace with previews enabled',
}

function ToolRow({ name }: { name: ClientToolName }) {
  const { purpose, effect, group } = TOOL_GUIDE[name]
  const tool = CLIENT_TOOLS[name]
  const requirement = group === 'code' ? 'Requires a language server' : needs[tool.requires]
  const supported = engines.value.filter(engine => offeredByBridge(name, engine.id))
  const coverage = tool.route === 'native-search' ? 'Engine only · outside Bridge'
    : !supported.length ? 'No listed engine'
    : supported.length === engines.value.length ? 'All listed engines'
    : supported.map(engine => engine.name).join(', ')

  return (
    <li class={styles.row}>
      <div>
        <code>{name}</code>
        <p>{purpose}</p>
        {requirement && <small>{requirement}</small>}
      </div>
      <div class={styles.access}>
        <strong>{effect}</strong>
        <span>{coverage}</span>
      </div>
    </li>
  )
}

export function UserTools() {
  const [query, setQuery] = useState('')
  const [engine, setEngine] = useState('')
  const [category, setCategory] = useState('')
  const q = toolQuery(query)
  const exact = BUILTIN_TOOLS.find(name => name.toLowerCase() === q)
  const visible = BUILTIN_TOOLS.filter(name => {
    const { purpose, effect, group } = TOOL_GUIDE[name]
    if ((engine && !offeredByBridge(name, engine)) || (category && group !== category)) return false
    return exact ? name === exact : [name, purpose, effect].some(text => text.toLowerCase().includes(q))
  })

  return (
    <div class={styles.guide}>
      <div class={styles.heading}>
        <h2>User tools</h2>
        <span role="status">{visible.length} of {BUILTIN_TOOLS.length}</span>
      </div>
      <p>What agents can do on your computer or in a workspace. Your setup and permissions can limit access in a chat.</p>
      <p>Engines: {engines.value.map(item => item.name).join(', ')}</p>
      <div class={styles.filters}>
        <TextInput type="search" aria-label="Search tools" placeholder="Find a tool by name or purpose"
          value={query} onInput={event => setQuery(event.currentTarget.value)} />
        <Select aria-label="Tool group" value={category} onChange={event => setCategory(event.currentTarget.value)}>
          <option value="">All groups</option>
          {groups.map(id => <option key={id} value={id}>{TOOL_GROUPS[id]}</option>)}
        </Select>
        <Select aria-label="Tools offered through Bridge" value={engine}
          onChange={event => setEngine(event.currentTarget.value)}>
          <option value="">All engines</option>
          {engines.value.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </div>
      {!visible.length && <p>No tools match. Try a shorter name or clear the filters.</p>}
      {groups.map(group => {
        const names = visible.filter(name => TOOL_GUIDE[name].group === group)
        if (!names.length) return null
        return (
          <section key={group}>
            <h3><i class={'fas fa-' + icons[group]} aria-hidden="true" />{TOOL_GROUPS[group]} <span>{names.length}</span></h3>
            <ul>{names.map(name => <ToolRow key={name} name={name} />)}</ul>
          </section>
        )
      })}
    </div>
  )
}
