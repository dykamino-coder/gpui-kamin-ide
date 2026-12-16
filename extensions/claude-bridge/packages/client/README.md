# @kamin/bridge-client

The client core of a Bridge chat: the session socket and its reconnects, the
session start, sending a message and following it to its final receipt, and the
messages that wait while the chat reconnects. Its root API and `session/` have
no dependency on KaminIDE, the DOM or Node: they run in a browser page,
Node 22+, Deno and Bun, and on any
socket through a small transport port.

`session/` also holds the tab's permission and engine policies. `host/` holds
the Node history store, transcript files and handler context assembly shared by
the IDE and workspace hosts. Windows and renderer events enter through
`WindowPort` and `TabPort`; the package never imports an application.

Every Bridge client uses it: the KaminIDE extension (`extension/src/main/ws/connection-manager.ts`),
the browser workspace host (`workspace/src/runtime.ts`, through the same
connection manager), and the browser client of a workspace host
(`browser-client/src/socket.ts`, published as `@kaminide/bridge-browser-client`
and used by the bundled browser UI), which reconnects with the same
`ReconnectSchedule` over the same socket port. Shells without a host policy of
their own use `BridgeSession`.

The package is private to this repository and is resolved by name
(`@kamin/bridge-client`) through tsconfig `paths`, Vite/Vitest aliases and
esbuild plugins; it is never installed with a `file:` dependency.

## Quick start

```ts
import { BridgeSession } from '@kamin/bridge-client'

const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token, cwd: '/work/project' })
chat.connect()
await chat.ready()
const id = chat.submit('Hello')
const receipt = await chat.settled(id!) // state 'read', or a refusal with its warning
chat.close()
```

Working examples, run by the CI against a real Bridge server
(`server/src/core/pty/client-library.e2e.test.ts`):

- `examples/headless.ts` (`runHeadless`) — a script: send, drop the transport,
  resume the same conversation, send again, read the conversation back as a
  history page. Command line: `examples/run-headless.ts`.
- `examples/browser.ts` + `examples/browser.html` — a chat box on a page; the
  page owns the DOM, `startChat(view, options)` wires it to a session.

## Public API

Everything exported from `index.ts` is public. Any deeper path
(`transport/*`, `session/*`, `host/*`) is internal and may change without notice.

| Export | What it is |
| --- | --- |
| `CLIENT_API_VERSION` | Version of this contract (see below). |
| `BridgeSession`, `BridgeSessionOptions`, `SessionState`, `SessionStatus`, `SessionRefusal` | One chat: `connect`, `ready`, `submit`, `settled`, `action`, `interrupt`, `send`, `drop`, `close`, `reauthenticate`, `onState`, `onReceipt`, `onMessage`, `onListenerError`, `state`, `sessionId`, `conversationId`. A refusal that would only repeat holds the session in `error` with its `refusal`: `invalid-token` (close 4001) waits for `reauthenticate(token)`, `not-found` and `parked` for `conversation.startNew()`/`retry()`. |
| `INVALID_TOKEN_NOTICE`, `NOT_FOUND_NOTICE` | The errors of those held states. |
| `SubmissionUpdate`, `Unsubscribe` | A message row as receipts report it; a listener's remover. |
| `SessionSocket`, `SocketListener`, `SocketFactory`, `webSocketFactory`, `webSocketPort`, `WebSocketLike`, `WebSocketConstructor`, `SOCKET_OPEN`, `SOCKET_CONNECTING` | The transport port and the standard WebSocket adapter (`webSocketPort` over sockets the caller makes). |
| `ReconnectSchedule`, `reconnectStep`, `RECONNECT_FIRST_MS`, `RECONNECT_BASE_MS`, `RECONNECT_MAX_MS`, `RECONNECT_JITTER`, `SOCKET_OPEN_TIMEOUT_MS` | The one reconnect policy of every client. The first retry comes after 250 ms, then 1 s doubling to 30 s. Each delay is jittered within [half, whole] of its step. The count resets only after `STABLE_RESET_MS` up. |
| `BridgeSession.history` (`SessionHistory`, `HistoryAnswer`) | Paged history of a session: `older(beforePos)`, `segment(fromTs, toTs)`, `onPage`, `onStatus`, `segmentIndex`, `replayComplete`. Pages go to listeners once; no records are kept. |
| `BridgeSession.conversation` (`SessionConversation`) | The conversation the session is bound to: `id`, `startNew()`, `retry()`. It runs the same identity rules as a KaminIDE tab. |
| `ConversationIdentity`, `Announcement`, `IdentityAction`, `IdentityReason`, `IdentityRecord`, `IdentityStamp`, `MAX_RESUME_FAILURES_BEFORE_FRESH`, `RESUME_LOOP_ALIVE_MS` | The identity state machine (INC-2026-0070). Resume, hold after not-found, park after fast resumed exits, the user's choice. Announcements are ordered by server session and revision: a stale one changes nothing, a repeat is only acknowledged again, so a tab never moves back to an older conversation. |
| `historyStart`, `olderPageRequest`, `segmentRequest`, `historyPage`, `historyStatus`, `HistoryCursor`, `HistoryPage`, `HistoryStatus`, `SegmentIndex` | History paging building blocks for hosts with their own store. |
| `sessionEndpoint`, `ServerFrame` | The session URL of a server; a server frame. |
| `SessionLink`, `LinkHost`, `RetryPlan` | Host building block: socket lifecycle, liveness and establish watchdogs, stability-gated backoff. |
| `HEARTBEAT_INTERVAL_MS`, `HEARTBEAT_DEAD_MS`, `PING_FRAME`, `PONG_TYPE` | Liveness, the same on every transport: a quiet link is asked with `session:ping` (the server answers `session:pong`), and a link silent for `HEARTBEAT_DEAD_MS` is dropped and resumed, re-sending what was in flight. Browsers hide protocol pings; only against a server without the probe does the link fall back to them where the transport has them. `BridgeSessionOptions.heartbeat` changes the two windows. |
| `SubmissionDesk`, `DeskHost`, `SubmitFrame`, `ReceiptFrame`, `SubmissionAction` | Host building block: send, hold, re-send or return each message; receipts. |
| `SubmissionHandoff`, `ReconnectOutbox`, `HeldMessage` | The desk's two queues (sent-but-unconfirmed, held-while-reconnecting). |
| `sessionStartFrame`, `SessionStart`, `SessionStartFrame`, `CLIENT_STREAM_PROTOCOL` | The first frame of every session socket (`history`, and `previousSessionId` for a new chat replacing a session). |
| `readFrame`, `describeLostFrame`, `LostFrames`, `FrameOutcome`, `LOST_FRAME_RESYNC_MS` | Frame parsing and lost-frame reporting without content. |
| `reconnectDelay`, `stickyRefusal`, `ConnectionRefusal`, close codes, timings, user-facing warnings | Shared policy values, one place for every client. |

`BridgeSession` is the simple policy: it resumes the known conversation after
every reconnect and denies client tool calls unless `toolCall` answers them.
A listener that throws never stops the session: the error goes to
`onListenerError` listeners (else `console.error`) and the other listeners and
the session's own work (confirming the session, sending held messages) go on.
Hosts with their own policy (conversation identity choices, permissions, views)
compose `SessionLink` and `SubmissionDesk` as the KaminIDE connection manager does.

## Versioning

`CLIENT_API_VERSION` is `1`. Adding an export, an optional option or a new
frame field keeps it. Removing or renaming an export, changing a documented
result, state or error, or making an option required raises it, in the same
change as every consumer in this repository. The package version stays `0.0.0`
while it is private; the Bridge release version is not tied to it.

## Rules

- No import of an app (`server`, `extension`, `webview`, `workspace`,
  `browser-client`); the import gate (`scripts/ci/bridge-app-imports.mjs`) forbids it.
- The root API and `session/` use no runtime global beyond `runtime.d.ts`,
  Node built-in or DOM. The portable type check and browser bundle test
  (`test/portability.test.ts`) enforce this; `host/` is checked by the Node hosts.
- No dependency besides `@kamin/bridge-submissions`.

Tests: `test/*.test.ts`, run by the extension suite (`npm test` in `extension/`).
