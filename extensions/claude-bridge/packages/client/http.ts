// @kamin/bridge-client/http — the Bridge server's HTTP API for a program
// without the IDE: a conversation deleted by the token (with the fallback an
// older server needs) and every transcript exported in checked byte ranges.
// A public entry of its own, so a chat client that never uses it does not
// carry it; covered by CLIENT_API_VERSION like the root entry.
export { BridgeHttp, bridgeHttpBase, HttpError, type BridgeHttpOptions, type BridgeToken, type HttpAnswer, type HttpFailure, type ServerVersion, type TokenOwner, type HttpBody, type HttpFetch, type HttpForm, type HttpInit, type HttpRequest, type HttpResponse, type RouteArgs, type RouteCall } from './transport/http.js'
export { HttpClient } from './transport/http-client.js'
export { WORKSPACE_ROUTES } from './transport/workspace-routes.js'
export { HTTP_ROUTES, routeTarget, type HttpMethod, type HttpRoute, type HttpRouteName, type RouteParams, type RouteQuery } from './transport/http-routes.js'
export { deleteConversationOnServer, type DeletionConnection, type DeletionResult, type DeletionServer } from './session/conversation-delete.js'
export { exportTranscripts, type ExportResult, type Transcript, type TranscriptProgress, type TranscriptSink } from './session/transcript-export.js'