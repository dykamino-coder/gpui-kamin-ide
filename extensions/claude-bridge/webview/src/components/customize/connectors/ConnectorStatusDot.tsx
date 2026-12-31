import type { JSX } from 'preact'
import light from '../../ui/WaitingLight.module.css'
import styles from './ConnectorStatusDot.module.css'

export type Status = 'onDemand' | 'connected' | 'disconnected' | 'error' | 'testing' | 'connecting'

interface Props {
  status: Status
}

export function ConnectorStatusDot({ status }: Props): JSX.Element {
  const cls = status === 'connecting' ? 'testing' : status
  const motion = cls === 'testing' ? ` ${light.activeDot}` : ''
  return <span class={`${light.dot} ${styles[cls] ?? styles.disconnected}${motion}`} />
}
