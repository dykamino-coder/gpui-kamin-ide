import type { ConnectionRefusal } from '@kamin/bridge-contracts/types'

/** What the user is told about a refusal. Client-owned text: the server's own
 *  close reason is never shown (see `closeCode`). */
export function refusalLabel(refusal: ConnectionRefusal): string {
  switch (refusal) {
    case 'session-limit':
      return 'The Bridge server refused this chat: this token already has the maximum number of sessions. Close another chat to free a slot.'
  }
}
