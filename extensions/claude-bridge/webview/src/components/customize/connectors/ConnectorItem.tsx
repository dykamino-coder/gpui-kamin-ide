import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { ConnectorStatusDot } from './ConnectorStatusDot'
import { ConnectorSourceTag } from './ConnectorSourceTag'
import { CatalogIcon } from '../shared/CatalogIcon'
import styles from './ConnectorItem.module.css'

interface Props {
  server: ExternalMcpServerInfo
  isActive: boolean
  onClick: () => void
}

export function ConnectorItem({ server, isActive, onClick }: Props): JSX.Element {
  const waiting = server.onDemand && !server.error && server.status === 'disconnected'
  const shortName = server.name.replace(/^plugin:[^:]+:/, '')
  const dotStatus = waiting ? 'onDemand' : server.status
  const count = server.tools.length
  const tools = count === 1 ? '1 tool' : `${count} tools`
  const descText = server.consent?.given === false ? 'Not allowed yet' : waiting ? `On demand · ${tools}` : server.status === 'connecting'
    ? 'testing...'
    : server.error
      ? server.error
      : server.status === 'connected'
        ? tools
        : server.status

  return (
    <Button size="bare" data-connector-row="" aria-pressed={isActive} title={`${server.name} — ${descText}${server.warning ? `\n${server.warning}` : ''}`}
      class={`${styles.item} ${isActive ? 'selected' : ''}`}
      onClick={onClick}
    >
      <CatalogIcon name={shortName} title={shortName + ' (' + server.type + ')'} iconKey={server.iconKey}
        pluginIconKey={server.pluginIconKey} pluginName={server.pluginName} />
      <div class={styles.info}>
        <div class={styles.name}>
          <span class={styles.label}>{shortName}</span>
          <ConnectorSourceTag server={server} />
        </div>
        <div class={styles.desc}>
          {descText}
          {server.warning && <span class={styles.warning}> · <i class="fas fa-triangle-exclamation" />Not everything was read</span>}
        </div>
      </div>
      <ConnectorStatusDot status={dotStatus} />
    </Button>
  )
}
