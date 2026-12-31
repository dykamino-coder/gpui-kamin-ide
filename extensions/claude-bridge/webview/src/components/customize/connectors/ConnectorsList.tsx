import { Strip } from '../../ui/Strip'
import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { ConnectorGroup } from './ConnectorGroup'
import { ConnectorItem } from './ConnectorItem'
import { BUILTIN_TOOLS, toolQuery } from '../../../../shared/builtin-tools'
import styles from './ConnectorsList.module.css'

interface Props {
  servers: ExternalMcpServerInfo[]
  filter: string
  selectedId: string | null
  onSelect: (id: string) => void
}

export function ConnectorsList({ servers, filter, selectedId, onSelect }: Props): JSX.Element {
  const q = filter.toLowerCase()
  const matches = (s: ExternalMcpServerInfo): boolean => !q || s.name.toLowerCase().includes(q)
  const connected = servers.filter(
    (s) => (s.status === 'connected' || s.status === 'connecting') && matches(s)
  )
  const rest = servers.filter((s) => s.status !== 'connected' && s.status !== 'connecting' && matches(s))
  // Failures stand apart from lazy servers that sleep: a red dot with OAuth or
  // ECONNREFUSED was lost among those that only wait for their first call.
  const errored = rest.filter((s) => !!s.error || s.status === 'error')
  const idle = rest.filter((s) => !s.error && s.status !== 'error')
  const onDemand = idle.filter(s => s.onDemand)
  const notAllowed = idle.filter(s => s.consent?.given === false)
  const sleeping = idle.filter(s => !s.onDemand && s.consent?.given !== false)

  const toolName = toolQuery(q)
  const showBuiltin = !q || 'user tools'.includes(q) || BUILTIN_TOOLS.some(name => name.toLowerCase().includes(toolName))

  return (
    <div data-vertical="" class={styles.container}>
      <Strip items="[data-connector-row]" />
      {showBuiltin && (
        <ConnectorGroup title="Built-in">
          <Button size="bare" data-connector-row="" aria-pressed={selectedId === '__builtin'}
            class={`${styles.builtinItem} ${selectedId === '__builtin' ? 'selected' : ''}`}
            onClick={() => onSelect('__builtin')}
          >
            <div class={styles.icon}><i class="fas fa-toolbox" /></div>
            <div class={styles.info}>
              <div class={styles.name}>User tools</div>
              <div class={styles.desc}>{BUILTIN_TOOLS.length} tools</div>
            </div>
          </Button>
        </ConnectorGroup>
      )}

      {notAllowed.length > 0 && (
        <ConnectorGroup title="Not allowed yet">
          <div class={styles.groupNote}>From the project's files. Starts only after you allow it.</div>
          {notAllowed.map(s => (
            <ConnectorItem key={s.id} server={s} isActive={selectedId === s.id} onClick={() => onSelect(s.id)} />
          ))}
        </ConnectorGroup>
      )}

      {connected.length > 0 && (
        <ConnectorGroup title="Connected">
          {connected.map((s) => (
            <ConnectorItem
              key={s.id}
              server={s}
              isActive={selectedId === s.id}
              onClick={() => onSelect(s.id)}
            />
          ))}
        </ConnectorGroup>
      )}

      {onDemand.length > 0 && (
        <ConnectorGroup title="On demand">
          <div class={styles.groupNote}>Starts on the first tool call.</div>
          {onDemand.map(s => (
            <ConnectorItem key={s.id} server={s} isActive={selectedId === s.id} onClick={() => onSelect(s.id)} />
          ))}
        </ConnectorGroup>
      )}

      {errored.length > 0 && (
        <ConnectorGroup title="Errors">
          {errored.map((s) => (
            <ConnectorItem
              key={s.id}
              server={s}
              isActive={selectedId === s.id}
              onClick={() => onSelect(s.id)}
            />
          ))}
        </ConnectorGroup>
      )}

      {sleeping.length > 0 && (
        <ConnectorGroup title="Not connected">
          {sleeping.map((s) => (
            <ConnectorItem
              key={s.id}
              server={s}
              isActive={selectedId === s.id}
              onClick={() => onSelect(s.id)}
            />
          ))}
        </ConnectorGroup>
      )}
    </div>
  )
}
