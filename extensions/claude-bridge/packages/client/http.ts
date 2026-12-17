// @kamin/bridge-client/http — the Bridge server's HTTP API for a program
// without the IDE: a conversation deleted by the token (with the fallback an
// older server needs) and every transcript exported in checked byte ranges.
// A public entry of its own, so a chat client that never uses it does not
// carry it; covered by CLIENT_API_VERSION like the root entry.
export { BridgeHttp, HttpError, type BridgeHttpOptions, type BridgeToken, type HttpAnswer, type HttpFailure, type ServerVersion, type HttpBody, type HttpFetch, type HttpRequest, type HttpResponse } from './transport/http.js'
export { deleteConversationOnServer, type DeletionConnection, type DeletionResult, type DeletionServer } from './session/conversation-delete.js'
export { exportTranscripts, type ExportResult, type Transcript, type TranscriptProgress, type TranscriptSink } from './session/transcript-export.js'