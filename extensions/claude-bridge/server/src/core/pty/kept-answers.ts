// Answers no transcript has: a side question, an information command. They live
// in the receipts of the session that gave them, and a session ends when its
// client closes. Here they wait for the next session of the same conversation,
// which takes them over as its own: they are told again, kept on, and go when
// that chat leaves the conversation.
import type { PublishedSubmissionReceipt } from '@kamin/bridge-submissions'
import type { PtySession } from '../types/pty'

type Names = readonly (string | null | undefined)[]
type Chat = Pick<PtySession, 'tokenId' | 'conversation' | 'cliConversationId' | 'launchConfig'>

/** Held at one time, in characters over all chats; the one longest without a new answer goes first. */
const MAX_TEXT = 16 * 1024 * 1024
const kept = new Map<string, PublishedSubmissionReceipt[]>()

const size = (answers: PublishedSubmissionReceipt[]): number =>
  answers.reduce((sum, { text, localResponse }) => sum + (text?.length ?? 0) + (localResponse?.length ?? 0), 0)

export const chatKeys = (tokenId: string, names: Names): string[] =>
  names.flatMap((name) => (name ? [JSON.stringify([tokenId, name])] : []))

/** All names a client can open this chat by. */
export const chatNames = (chat: Chat): Names => [
  chat.conversation?.id,
  chat.cliConversationId,
  chat.launchConfig?.resumeConversationId,
]

interface Asked {
  text: string
  receipt?: PublishedSubmissionReceipt
}

/** `changed` came into the chat's `items`, or left them. */
export function keepAnswers(session: Chat, changed: Asked | undefined, items: ReadonlyMap<string, Asked>): void {
  if (changed?.receipt?.localResponse === undefined) return
  const answers = [...items.values()].flatMap(({ receipt }) =>
    receipt?.localResponse !== undefined && receipt.state === 'read' ? [receipt] : [],
  )
  for (const key of chatKeys(session.tokenId, chatNames(session))) {
    kept.delete(key)
    if (answers.length) kept.set(key, answers)
  }
  let total = [...kept.values()].reduce((sum, chat) => sum + size(chat), 0)
  for (const [key, chat] of kept) {
    if (total <= MAX_TEXT) break
    kept.delete(key)
    total -= size(chat)
  }
}

/** The receipt is over; an answer in it goes too. */
export function dropAnswer(session: Chat, id: string, items: Map<string, Asked>): void {
  const item = items.get(id)
  if (items.delete(id)) keepAnswers(session, item, items)
}

export function keptAnswers(tokenId: string, names: Names): readonly PublishedSubmissionReceipt[] {
  for (const key of chatKeys(tokenId, names)) {
    const answers = kept.get(key)
    if (answers) return answers
  }
  return []
}

/** What a new session of the chat begins with. */
export const takenAnswers = (session: Chat): Map<string, Asked> =>
  new Map(
    keptAnswers(session.tokenId, chatNames(session)).map((receipt) => [
      receipt.id,
      { text: receipt.text ?? '', receipt },
    ]),
  )
