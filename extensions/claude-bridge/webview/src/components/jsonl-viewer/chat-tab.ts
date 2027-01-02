import { createContext } from 'preact'
import { useContext } from 'preact/hooks'
import { activeTabId } from '../../signals/tabs'

/** The chat whose rows these are. During a switch the rows of the chat before stay on
 *  the screen for a moment (FeedFrame). Read from the chat that opens, their state was
 *  lost: a delivery note went, a finished error asked to send again, and all moved. */
export const ChatTab = createContext<string | null>(null)

/** Outside the feed: the active chat. */
export function useChatTab(): string | null {
  return useContext(ChatTab) ?? activeTabId.value
}