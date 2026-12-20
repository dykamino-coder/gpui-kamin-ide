import type { JSX } from 'preact'
import type { AgentEngineInfo } from '@kamin/bridge-contracts/types'
import { engineInfo } from '../../signals/agent'

/** One renderer for engine identities in both chat hosts. Brand colour is
 * independent of text colour; disabled rows still dim the entire mark. */
export function EngineIcon({ engine, info, size, muted = false }: {
  engine?: unknown
  info?: AgentEngineInfo
  size?: number
  muted?: boolean
}): JSX.Element {
  const descriptor = info ? { ...engineInfo(info.id, [info]), ...info } : engineInfo(engine)
  const mark = descriptor.brandIcon
  const style = {
    width: '1em', height: '1em', display: 'inline-block', flexShrink: 0,
    verticalAlign: '-0.125em', fontSize: size === undefined ? undefined : `${size}px`,
    opacity: muted ? 0.45 : undefined,
  }
  return mark?.paths.length
    ? <svg class="engine-icon" data-engine-icon={descriptor.id} role="img" aria-label={descriptor.name}
      viewBox="0 0 24 24" style={{ ...style, color: mark.color }} fill="currentColor">
      {mark.paths.map((path, index) => <path key={index} d={path} />)}
    </svg>
    : <i class={`engine-icon fas ${descriptor.icon}`} data-engine-icon={descriptor.id}
      role="img" aria-label={descriptor.name} style={style} />
}
