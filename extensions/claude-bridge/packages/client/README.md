# @kamin/bridge-client

The client core of a Bridge chat: the session socket and its reconnects, the
session start, sending a message and following it to its final receipt, and the
messages that wait while the chat reconnects. It has no dependency on KaminIDE,
the DOM or Node: it runs in a browser page, Node 22+, Deno and Bun, and on any
socket through a small transport port.

Both Bridge hosts use it: the KaminIDE extension (`extension/src/main/ws/connection-manager.ts`)
and the browser workspace host (`workspace/src/runtime.ts`, through the same
connection manager). Shells without a host policy of their own use `BridgeSession`.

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
  resume the same conversation, send again. Command line: `examples/run-headless.ts`.
- `examples/browser.ts` + `examples/browser.html` — a chat box on a page; the
  page owns the DOM, `startChat(view, options)` wires it to a session.

## Public API

Everything exported from `index.ts` is public. Any deeper path
(`transport/*`, `session/*`) is internal and may change without notice.

| Export | What it is |
| --- | --- |
| `CLIENT_API_VERSION` | Version of this contract (see below). |
| `BridgeSession`, `BridgeSessionOptions`, `SessionState`, `SessionStatus` | One chat: `connect`, `ready`, `submit`, `settled`, `action`, `interrupt`, `send`, `drop`, `close`, `onState`, `onReceipt`, `onMessage`, `state`, `sessionId`, `conversationId`. |
| `SubmissionUpdate`, `Unsubscribe` | A message row as receipts report it; a listener's remover. |
| `SessionSocket`, `SocketListener`, `SocketFactory`, `webSocketFactory`, `WebSocketLike`, `WebSocketConstructor`, `SOCKET_OPEN`, `SOCKET_CONNECTING` | The transport port and the standard WebSocket adapter. |
| `sessionEndpoint`, `ServerFrame` | The session URL of a server; a server frame. |
| `SessionLink`, `LinkHost`, `RetryPlan` | Host building block: socket lifecycle, liveness and establish watchdogs, stability-gated backoff. |
| `SubmissionDesk`, `DeskHost`, `SubmitFrame`, `ReceiptFrame`, `SubmissionAction` | Host building block: send, hold, re-send or return each message; receipts. |
| `SubmissionHandoff`, `ReconnectOutbox`, `HeldMessage` | The desk's two queues (sent-but-unconfirmed, held-while-reconnecting). |
| `sessionStartFrame`, `SessionStart`, `SessionStartFrame`, `CLIENT_STREAM_PROTOCOL` | The first frame of every session socket. |
| `readFrame`, `describeLostFrame`, `LostFrames`, `FrameOutcome`, `LOST_FRAME_RESYNC_MS` | Frame parsing and lost-frame reporting without content. |
| `DegradedFrames`, `statedSubmissionWire` | Receipts read without failing fields or skipped (counted, reported by field, no reattach); the submission format the server stated at session start. |
| `reconnectDelay`, `stickyRefusal`, `ConnectionRefusal`, close codes, timings, user-facing warnings | Shared policy values, one place for every client. |

`BridgeSession` is the simple policy: it resumes the known conversation after
every reconnect and denies client tool calls unless `toolCall` answers them.
Hosts with their own policy (conversation identity choices, permissions, views)
compose `SessionLink` and `SubmissionDesk` as the KaminIDE connection manager does.

## Versioning

`CLIENT_API_VERSION` is `2`. Adding an export, an optional option or a new
frame field keeps it. Removing or renaming an export, changing a documented
result, state or error, or making an option required raises it, in the same
change as every consumer in this repository. The package version stays `0.0.0`
while it is private; the Bridge release version is not tied to it.

- 2: `readFrame` reads a submission receipt outside the contract as `ok` with
  `dropped` fields, or `skipped` when it names no message (was `malformed`, which
  reattached); `DeskHost.send` returns whether the frame was sent.

## Rules

- No import of an app (`server`, `extension`, `webview`, `workspace`,
  `browser-client`); the import gate (`scripts/ci/bridge-app-imports.mjs`) forbids it.
- No runtime global beyond `runtime.d.ts`, no Node built-in, no DOM: the package
  type-check and the browser bundle test (`test/portability.test.ts`) fail otherwise.
- No dependency besides `@kamin/bridge-submissions`.

Tests: `test/*.test.ts`, run by the extension suite (`npm test` in `extension/`).
