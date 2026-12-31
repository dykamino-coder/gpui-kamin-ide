// Identity stays on the same tile while the engine sleeps or its tab is pinned.
import type { TabInfo } from '@kamin/bridge-contracts/types'
import { ProblemMark } from '../../components/common/ProblemMark'
import { EngineIcon } from '../../components/common/EngineIcon'
import { WaitingMark } from '../../components/common/WaitingMark'
import styles from './ChatMark.module.css'

type Chat = Pick<TabInfo, 'color' | 'engine' | 'asks' | 'dormant'> & Partial<Pick<TabInfo, 'status' | 'error'>>
export function ChatMark({ chat, pinned, sidebar }: { chat: Chat; pinned?: boolean; sidebar?: boolean }) {
  const color = chat.color && /^#[a-f0-9]{6}$/i.test(chat.color) ? chat.color : undefined
  const problem = chat.status === 'error'
  const connected = chat.status === 'connected'
  return (
    <i class={styles.mark} data-tooltip={sidebar && !problem && !chat.asks ? chat.status : undefined}
      style={color ? { '--chat-color': color } : undefined} data-tile={!!color} data-chat-tone={color?.slice(1).toLowerCase()}>
      {problem ? <ProblemMark reason={chat.error} /> : chat.asks ? <WaitingMark /> : pinned ? <i class="fas fa-thumbtack" /> :
        <EngineIcon engine={chat.engine} muted={chat.dormant || (sidebar && !connected)} />}
    </i>
  )
}
