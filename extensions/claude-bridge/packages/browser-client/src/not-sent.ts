/** The frame did not leave the page: it has no connection now, or it has ended.
 *  Told from any other failure of a send by its class, never by its text. */
export class NotSentError extends Error {
  override readonly name = 'NotSentError'
  constructor(why: 'disconnected' | 'page-closed') {
    super(why === 'disconnected' ? 'KBridge is disconnected; the request was not sent' : 'The page was closed; the request was not sent')
  }
}
