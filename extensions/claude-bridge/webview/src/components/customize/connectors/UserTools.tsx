// Client tool guide. The gateway can offer fewer tools in a particular chat.
import { useBridge } from '../../../hooks/useBridge'
import { useEffect, useState } from 'preact/hooks'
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

function ToolRow({ name, available }: { name: ClientToolName; available?: Set<string> }) {
  const { purpose, effect, group } = TOOL_GUIDE[name]
  const tool = CLIENT_TOOLS[name]
  const prerequisite = group === 'code' ? 'Requires a language server' : needs[tool.requires]
  const missing = tool.route !== 'native-search' && available && !available.has(name)
  const unavailable = 'Unavailable on this host'
  const note = prerequisite ? ' · ' + unavailable : unavailable
  const supported = engines.value.filter(engine => offeredByBridge(name, engine.id))
  const coverage = tool.route === 'native-search' ? 'Engine only · outside Bridge'
    : !supported.length ? 'No listed engine'
    : supported.length === engines.value.length ? ''
    : supported.map(engine => engine.name).join(', ')

  return (
    <li class={styles.row}>
      <div>
        <code>{name}</code>
        {!prerequisite && tool.route !== 'native-search' && (
          <span class={styles.availability} data-space={note}>{missing && note}</span>
        )}
        <p>{purpose}</p>
        {prerequisite && <small>{prerequisite}<span data-space={note}>{missing && note}</span></small>}
      </div>
      <div class={styles.access}>
        <strong>{effect}</strong>
        {coverage && <span>{coverage}</span>}
      </div>
    </li>
  )
}

export function UserTools() {
  const bridge = useBridge()
  const [available, setAvailable] = useState<Set<string>>()
  useEffect(() => {
    let live = true
    setAvailable(undefined)
    void bridge?.getHostTools?.().then(names => {
      if (live && names) setAvailable(new Set(names))
    }).catch(() => {})
    return () => { live = false }
  }, [bridge])
  const [query, setQuery] = useState('')
  const [engine, setEngine] = useState('')
  const [category, setCategory] = useState('')
  const q = toolQuery(query)
  const exact = BUILTIN_TOOLS.find(name => name.toLowerCase() === q)
  const visible = BUILTIN_TOOLS.filter(name => {
    const { purpose, effect, group } = TOOL_GUIDE[name]
    if ((engine && (!offeredByBridge(name, engine) || (available && !available.has(name)))) || (category && group !== category)) return false
    return exact ? name === exact : [name, purpose, effect].some(text => text.toLowerCase().includes(q))
  })

  return (
    <div class={styles.guide}>
      <div class={styles.heading}>
        <h2>User tools</h2>
        <span role="status">{visible.length} of {BUILTIN_TOOLS.length}</span>
      </div>
      <p>What agents can do on your computer or in a workspace. Your setup and permissions can limit access in a chat.</p>
      <p>Engine support · {engines.value.map(item => item.name).join(', ')}. <span>{available ? 'Host availability checked.' : 'Host availability unknown.'}</span></p>
      <div class={styles.filters}>
        <TextInput type="search" aria-label="Search tools" placeholder="Find a tool by name or purpose"
          value={query} onInput={event => setQuery(event.currentTarget.value)} />
        <Select aria-label="Tool group" value={category} onChange={event => setCategory(event.currentTarget.value)}
          options={[{ value: '', label: 'All groups' }, ...groups.map(value => ({ value, label: TOOL_GROUPS[value] }))]} />
        <Select aria-label="Tools offered through Bridge" value={engine}
          onChange={event => setEngine(event.currentTarget.value)}
          options={[{ value: '', label: 'All engines' }, ...engines.value.map(item => ({ value: item.id, label: item.name }))]} />
      </div>
      {!visible.length && <p>No tools match. Try a shorter name or clear the filters.</p>}
      {groups.map(group => {
        const names = visible.filter(name => TOOL_GUIDE[name].group === group)
        if (!names.length) return null
        return (
          <section key={group}>
            <h3><i class={'fas fa-' + icons[group]} aria-hidden="true" />{TOOL_GROUPS[group]} <span>{names.length}</span></h3>
            <ul>{names.map(name => <ToolRow key={name} name={name} available={available} />)}</ul>
          </section>
        )
      })}
    </div>
  )
}
