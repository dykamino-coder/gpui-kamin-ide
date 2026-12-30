// Identity stays on the same tile while the engine sleeps or its tab is pinned.
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { ProblemMark } from '../../components/common/ProblemMark'
import { EngineIcon } from '../../components/common/EngineIcon'
import { WaitingMark } from './WaitingMark'
import styles from './ChatMark.module.css'

type Chat = Pick<TabInfo, 'color' | 'engine' | 'asks' | 'dormant'> & Partial<Pick<TabInfo, 'status' | 'error'>>
export function ChatMark({ chat, pinned, sidebar }: { chat: Chat; pinned?: boolean; sidebar?: boolean }) {
  const color = chat.color && /^#[a-f0-9]{6}$/i.test(chat.color) ? chat.color : undefined
  const problem = chat.status === 'error'
  const connected = chat.status === 'connected'
  return <>
    {problem ? null : chat.asks ? <WaitingMark tab={chat} /> : sidebar && <i class={'ws-status ' + (connected ? 'connected' : '')} />}
    <i class={styles.mark} style={color ? { '--chat-color': color } : undefined} data-tile={!!color}>
      {problem ? <ProblemMark reason={chat.error} /> : pinned && !chat.asks ? <i class="fas fa-thumbtack" /> :
        <EngineIcon engine={chat.engine} muted={chat.dormant || (sidebar && !connected)} />}
    </i>
  </>
}
