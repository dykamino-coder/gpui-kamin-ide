// Opening and deleting one conversation exclude each other for their whole
// duration: a deletion awaits the engines' native cleanup. Keys name the token
// and an id of the conversation, logical or native.

/** Conversations whose deletion runs. */
const deleting = new Set<string>()
/** Conversations a createSession is opening (until it returns), with a count. */
const opening = new Map<string, number>()

const key = (tokenId: string, id: string) => `${tokenId}\0${id}`

/** Whether a createSession is opening this conversation right now. */
export function isConversationOpening(tokenId: string, conversationId: string): boolean {
  return opening.has(key(tokenId, conversationId))
}

export function assertNotBeingDeleted(tokenId: string, conversationId: string): void {
  if (deleting.has(key(tokenId, conversationId))) throw new Error('This conversation is being deleted.')
}

/** Mark a conversation as being opened; returns the release. */
export function holdOpening(tokenId: string, conversationId: string): () => void {
  assertNotBeingDeleted(tokenId, conversationId)
  const name = key(tokenId, conversationId)
  opening.set(name, (opening.get(name) ?? 0) + 1)
  return () => {
    const left = (opening.get(name) ?? 1) - 1
    if (left > 0) opening.set(name, left)
    else opening.delete(name)
  }
}

/** Mark every id of a conversation as being deleted; returns the release, or
 *  null when one of them is being opened or deleted already. */
export function holdDeletion(tokenId: string, ids: Iterable<string>): (() => void) | null {
  const names = [...ids].map((id) => key(tokenId, id))
  if (names.some((name) => opening.has(name) || deleting.has(name))) return null
  for (const name of names) deleting.add(name)
  return () => {
    for (const name of names) deleting.delete(name)
  }
}
