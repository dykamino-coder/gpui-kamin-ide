# @kamin/bridge-client

The client core of a Bridge chat: the session socket and its reconnects, the
session start, sending a message and following it to its final receipt, and the
messages that wait while the chat reconnects. Its root API and `session/` have
no dependency on KaminADE, the DOM or Node: they run in a browser page,
Node 22+, Deno and Bun, and on any
socket through a small transport port.

`session/` also holds the tab's permission and engine policies, and the
history rules every host and view shares: the display order of transcript rows
(`order-entries`, by file position, one time scale and parent), the active branch after rewinds
(`activeBranchIds` returns a UUID set or `null` when the segment cannot be
filtered; `progressNotes` tells Claude's
notes between tool calls from its reasoning; `compactionAfter` and `endsCompaction`
follow a running compaction, with the tokens written so far; `BranchSegments` finds the compactions a chat stands on and the parts
of its file a rewind left), human prompts (`isMainChatUserEntry`), task notices
(`taskNotificationText` finds one in a record, `parseTaskNotification` reads what a task
left, `parseHookWake` a hook that wakes the chat), the live rows kept while a view reads an archive (`pending-history`), the transition a view
is in between segments (`range-transitions`), the open question cards a host
keeps for every page (`question-ledger`) and the bounded index of transcript
rows that settled a submission (`transcript-claims`). `host/` holds the chat
tab a host runs (`host/session-tab.ts` is what the host holds; `host/tab-session.ts`
puts its protocol, history store, permissions, engine, tool calls and their
outcomes together from the `host/tab-*.ts` parts) with the Node history store, transcript
files, the questions a chat still asks after its tab closed (`host/left-questions.ts`)
and handler context it uses. What only the host can do (its tools, shells,
hooks, notices, storage) enters through `SessionTabPorts`; windows and renderer
events through `WindowPort` and `TabPort`. The package never imports an application.

Every Bridge client uses it: the KaminADE extension (through `packages/host/main/ws/kaminide-tab.ts`),
the browser workspace host (`workspace/src/runtime.ts`, through the same
connection manager), and the browser client of a workspace host
(`packages/browser-client/src/socket.ts`, published as `@kaminide/bridge-browser-client`
and used by the bundled browser UI), which reconnects with the same
`ReconnectSchedule` over the same socket port. Shells without a host policy of
their own use `BridgeSession`.

Inside this repository the package is resolved by name (`@kamin/bridge-client`)
through tsconfig `paths`, Vite/Vitest aliases and esbuild plugins, from source;
it is never installed with a `file:` dependency.

### Main chat and agent transcripts

`@kamin/bridge-client/transcript` exposes the same message rules used by the
chat and server segment index. Apply them to ordered journal records.

```ts
import { ConversationMessageCounter, conversationRecordKind, isSubagentRecord } from '@kamin/bridge-client/transcript'

const counter = new ConversationMessageCounter()
for (const row of entries) {
  if (isSubagentRecord(row)) renderAgentActivity(row)
  else renderChatRow(conversationRecordKind(row), row)
  total += counter.add(row)
}
```

`conversationRecordKind` distinguishes human, assistant, action, tool, thought,
task, teammate and system records. Use `conversationText` for reader-facing text
and `isConversationMessage` for countable prose and prompts. A visible API error
can be an assistant notice without being an answer. The counter de-duplicates
replayed rows and split replies. Keep one counter per conversation, save
`checkpoint()` alongside the running total and restore it with
`ConversationMessageCounter.resume(keys)`. For one array use
`countConversationMessages(entries)`.

Claude Code stores a message given to a running turn as an attachment row.
`asUserRecord` reads it as the user row it stands for, words and pictures alike.
Ask `conversationRecordKind` first: agents, channels and tasks use the same row.

`onReply` and `ask()` follow the main agent. A top-level `agentId`,
`subagentId` or `isSidechain` marks a child record. Its transcript remains
available through history. A nested tool result naming a child does not
change the parent record's origin.

### Live presentation

`MessageDisplay` from `@kamin/bridge-client/transcript` applies a live
`jsonl:display` update to a view. Feed `set(tabId, messageId, displayContent)`
from the browser client's `onMessageDisplay` event, render `project(tabId, row)`,
and call `clear(tabId)` when discarding a transcript. Keep the original row
for history and model input. An override can arrive after the original text
was visible. It is not a redaction mechanism.

## Drafts and attachments

The optional `@kamin/bridge-client/composer` entry works with both the native
page transport and the workspace browser client. Connect one binding per
workspace and watch each open tab before editing it.

```ts
import { connectWorkspaceDrafts } from '@kamin/bridge-client/composer'

const drafts = connectWorkspaceDrafts(workspace, {
  changed: () => showSaveStatus(drafts.client.status(tabId)),
  notice: (id, text) => showNotice(id, text),
})
const stop = drafts.client.watch(tabId, draft => renderDraft(draft))
drafts.client.save(tabId, { text: 'Follow up', attachments: [] })
const original = await drafts.whole(tabId, pendingMessage)
stop()
drafts.dispose()
```

Use a fresh attachments array when its contents change. The client caches
the manifest by identity and strips previews only for images the host can
reopen. `draftOf` checks file references and reports missing fields. Upload
files through the workspace before passing their references to `save`.
On reconnect the binding reads the current revision. A write with no reply
is never sent again automatically. For a conflict, `resolve(id, true)` keeps
local edits and `resolve(id, false)` loads the host copy. A message that returns
while the page holds newer text needs no choice: one the person took back goes in
front of that text, and the host keeps a refused one beside the draft.
`whole` returns undefined if the host cannot recover a truncated message.

## The model and effort selectors

The same entry holds what a model selector lists and what a pick does. The
page draws the options and keeps the choice; these functions hold no state.

```ts
import { effortMenuOptions, effortShown, modelOptions, modelsOf, planModelSelection, selectedOption } from '@kamin/bridge-client/composer'
import { entryOf } from '@kamin/bridge-client/transcript'

const models = modelsOf(engine.id, listed)        // the engine's reply to engine:models, once it came
const options = modelOptions(models, engine)      // in menu order, without superseded versions
const shown = selectedOption(chat.model, models, engine)
const entry = entryOf(chat.model, models)
const level = effortShown(engine, chat, lastPicked, entry)
const levels = effortMenuOptions(entry, engine, level)
const action = planModelSelection(chat.engine, options[0].value, engine.id)
```

`engine` is an `AgentEngineInfo` from the server's registry. `selectedOption`
returns a model missing from the list as it is, so an open chat never changes
its model by itself. `effortShown` reads the level the engine reports, then the
level its model variant encodes, then the catalog default, and answers Auto if
none is known. An engine that reports no level shows `lastPicked`, else High.
`planModelSelection` says whether a pick changes the model, switches the engine,
opens a chat or is remembered for the next one. `pickedModel` keeps the chat's
level when the new model has a variant for it.

## The list of commands

`commandList(typed, commands, before)` gives the commands that fit the text of
the field, or null when it is not a command. `moveInCommands` is an arrow key.
`enterInCommands` says what Enter does: a name typed in full is sent, a part of
one or a row chosen with the arrow keys is completed.

```ts
import { commandList, enterInCommands, moveInCommands } from '@kamin/bridge-client/composer'

let list = commandList(field.value, commands)     // on input
if (list && key === 'ArrowDown') list = moveInCommands(list, 1)
const enter = list && enterInCommands(list)       // { act: 'send' } or { act: 'complete', name }
```

## Installing

The package is distributed only as an asset of each GitHub Release of this
repository, never through an npm registry (`private: true` stays set and blocks
a registry publish). Download `kaminide-bridge-client-<version>.tgz` from the
release whose Bridge server you connect to (`<version>` is that server version)
and install the file:

```sh
gh release download "kaminide-v<app version>" --repo dykamino-coder/gpui-kamin-ide --pattern 'kaminide-bridge-client-*.tgz'
npm install "./kaminide-bridge-client-<version>.tgz"
```

The tarball carries its two dependencies inside (`bundleDependencies`):
`@kamin/bridge-submissions` (the submission format) and `@kamin/bridge-elicitation`
(the question relay contract), so the install needs no registry access to any name.

## Packing

Run the following command in [packages/client](https://github.com/dykamino-coder/gpui-kamin-ide/tree/main/extensions/claude-bridge/packages/client) in a source checkout.

`node scripts/pack.mjs [--version <semver>] [--out <dir>]` builds `dist/` (ESM
and declarations of the public entry only, `tsconfig.build.json`) for this
package, `@kamin/bridge-submissions` and `@kamin/bridge-elicitation`, stages the release tarball
`kaminide-bridge-client-<version>.tgz` (version: the Bridge server version by
default) with both dependencies bundled, installs that one file offline into a
clean project, type-checks and compiles `examples/headless.ts` there against the
public entry, runs the `./http`, `./transcript` and `./chat-view` probes, bundles
`examples/browser.ts` for the browser from the installed package, and checks
that an internal name does not type-check. The server suite runs that project's
example as its own process against a real Bridge server
(`server/src/core/pty/client-library-packed.e2e.test.ts`, the Bridge server
checks of every pull request that touches `packages/`), and the release
workflow attaches the same tarball (`scripts/release/pack-embedding.mjs`).

## Footprint

`node scripts/release/library-metrics.mjs --tarballs <dir> [--baseline <dir> ...]`
measures the three release libraries from their tarballs (the output of
`scripts/release/pack-embedding.mjs --out <dir>`, or a release's assets): each
is installed into a scratch project and measured there.

- Packed and unpacked size, and file count.
- Cold import: a new Node process per import, median of 7.
- For this client: heap after import, and heap, RSS and sockets of 10 idle
  sessions after 3 s against a local WebSocket server that accepts the session
  socket and never answers.

It prints the tables below. Measured 2026-12-19 on Windows 11, Node 26.15.0:
`release-1.0.181` and `release-1.0.182` are the release assets, and
`main-a7cc6a2` is packed from that commit. This client was first released
with 1.0.182. The socket count is the library's own.

A live chat, measured once on the acceptance stand (2026-12-19, server
6.3.261 at main a7cc6a2f1; one web-client tab, one Claude turn, then idle):

- The page holds one WebSocket, `/bridge` to the workspace host. Opening a
  chat adds none.
- The host holds one session WebSocket to the server per chat.
- The server process goes from 13 to 23 sockets of every kind (Node `Socket`
  handles: the CLI's terminal, its MCP stream and hook calls, upstream
  connections). That is +10 for the running Claude chat, unchanged after the
  turn and at idle.
- Closing the chat ends the session socket and the terminal.

Ten open-turn-close cycles followed. Each opened a chat, waited for a Claude
reply, closed the tab and waited 10 s. Sockets were read inside the
containers from `/proc/<pid>/fd` and `/proc/net/tcp`:

| After | server process sockets | session sockets | terminals | host → server |
| --- | ---: | ---: | ---: | ---: |
| before the first cycle | 17 | 0 | 0 | 2 |
| each of cycles 1–10 (23–28 while the chat ran) | 17 | 0 | 0 | 2 |
| 1, 3 and 5 min after the last | 17 | 0 | 0 | 2 |
| 20 min after the last | 14 | 0 | 0 | 0 |

The count stays flat from the first cycle on, so no session holds a socket
after it ends. The rest are HTTP keep-alive connections:

- 2 connections from the server to its own port (both ends are in the
  server process, so 4 sockets). The dashboard background jobs
  (`core/dashboard/background-jobs.ts`) fetch the server's own API every 2 and
  5 minutes through Node's global `fetch` pool. undici keeps an idle socket
  for at most 600 s by default, and the 2-minute usage refresh reuses it
  before then, so the pool stays at its two connections.
- Clients on the Windows side of the port forward (podman gateway): 6
  connections held idle by their callers. These builds kept an idle inbound
  connection for 2 h; now 11 minutes (`server/src/core/server/http-timeouts.ts`).
- The workspace host's 2 connections to the server, which it closed after
  about 15 minutes idle.

#### @kaminide/bridge-workspace-host

| | release-1.0.181 (6.3.258) | main-a7cc6a2 (6.3.261) |
| --- | ---: | ---: |
| packed | 370.3 KiB | 391.7 KiB |
| unpacked | 1467.3 KiB | 1555.0 KiB |
| files | 4 | 4 |
| cold import, median (min) | 161.9 ms (138.8) | 169.6 ms (159.7) |

#### @kaminide/bridge-browser-client

| | release-1.0.181 (6.3.258) | main-a7cc6a2 (6.3.261) | trimmed (6.3.262) |
| --- | ---: | ---: | ---: |
| packed | 74.6 KiB | 109.9 KiB | 39.3 KiB |
| unpacked | 258.4 KiB | 388.4 KiB | 136.4 KiB |
| files | 8 | 8 | 6 |
| cold import, median (min) | 7.9 ms (6.7) | 7.7 ms (6.7) | 6.9 ms (5.9) |

Where the browser client's +35 KiB packed (+47%) went. Sizes are gzip of
each file. The JS is split by source module through the source map:

- `index.js.map`: 29.0 → 55.5 KiB, which is three quarters of the growth.
  The map embeds the full source text (`sourcesContent`) of every module
  newly bundled from this client.
- `index.js`: 10.5 → 17.4 KiB. Raw source bytes by module:
  - `client/transport/http.ts` +10.8 KB and `http-routes.ts` +5.5 KB.
    `workspace-http.ts` uses `BridgeHttp` for five workspace-host routes;
    the bundle carries the whole Bridge route table.
  - Submission validation, +5.4 KB: `submission-validation`,
    `wire-validation`, `navigation` and `wire-version`. It reaches the
    bundle only through the `@kamin/bridge-client` root entry that
    `src/socket.ts` imports. The browser client calls none of it, and tree
    shaking keeps it because of module-level code.
  - `wire-versions` +1.9 KB, `message-parts`, `invoke-policy` and
    `workspace-protocol`. These are the same code as before, now shared with
    this client (`src/parts.ts`, `src/invoke-policy.ts` and others moved
    out).
- `index.d.ts`: +1.6 KiB.

A browser client does not need the embedded source text in its map, the
routes other than the workspace host's, or the submission validation. The
trimmed column drops all three: the tarball ships no source map, the
workspace host's five routes have their own table
(`transport/workspace-routes.ts`) and a route-free `HttpClient`, the socket
imports the transport subpath, and `sideEffects: false` lets the bundler drop
unused modules. `scripts/release/library-budget.json` holds the limits CI
checks.

#### @kamin/bridge-client

| | release-1.0.182 (6.3.259) | main-a7cc6a2 (6.3.261) |
| --- | ---: | ---: |
| packed | 103.8 KiB | 129.4 KiB |
| unpacked | 346.5 KiB | 432.0 KiB |
| files | 121 | 144 |
| cold import, median (min) | 39.3 ms (37.1) | 43.6 ms (35.8) |
| heap after import | 721.4 KiB | 752.1 KiB |
| heap per idle session | 203.7 KiB | 202.7 KiB |
| RSS per idle session | 204.0 KiB | 292.0 KiB |
| sockets opened per session | 1.0 | 1.0 |
| sockets open per idle session | 1.0 | 1.0 |

## Quick start

```ts
import { BridgeSession } from '@kamin/bridge-client'

const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token, cwd: '/work/project' })
try {
  chat.connect()
  await chat.ready({ timeoutMs: 20_000 })
  const reply = await chat.ask('Hello') // the engine's committed answer
  console.log(reply.text)
} finally {
  chat.close() // also on an error; every wait still open fails with SessionError 'closed'
}
```

Working examples, run by the CI against a real Bridge server
(`server/src/core/pty/client-library.e2e.test.ts`):

- [headless.ts](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/client/examples/headless.ts) (`runHeadless`) asks a question, drops the transport,
  resumes the conversation, asks again and reads a history page.
  Run it with [run-headless.ts](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/client/examples/run-headless.ts).
- [browser.ts](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/client/examples/browser.ts) and [browser.html](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/client/examples/browser.html) implement a chat box.
  The page owns the DOM. `startChat(view, options)` wires it to a session and
  shows the engine's reply as it streams.

## Public API

`@kamin/bridge-client` (`index.ts`) is the public entry: what a program needs
to open a chat on a Bridge server without the IDE. `test/public-entry.test.ts`
fixes its export list and keeps every `host/` and `node/` module out of its
import graph.

| Export | What it is |
| --- | --- |
| `CLIENT_API_VERSION` | Version of this contract (see below). |
| `BridgeSession`, `BridgeSessionOptions`, `SessionState`, `SessionStatus`, `SessionRefusal` | One chat: `connect`, `ready`, `ask`, `submit`, `settled`, `action`, `escape`, `interrupt`, `send`, `drop`, `close`, `reauthenticate`, `onState`, `onReceipt`, `onActionRefused`, `onReply`, `onTurn`, `onMessage`, `onListenerError`, `state`, `sessionId`, `conversationId`, `working`. `SessionState` is a union: `authenticated` always carries `sessionId`, no other status does. `onMessage` hears only the frames the session took: the frames the session machine consumes, a frame missing a field its state change needs, stream frames of another session, and history of another conversation or of an identity not announced yet (it comes after the announcement) never reach it. `settled(id)` answers at once when the final row already came (the latest 256 are kept). `ask(text)` sends a message and resolves with the last committed reply of the turn that took it (a turn that committed only thinking answers with that); asks go one at a time, so two asks never share a turn. `action(id, 'close-dialog', { dialogEpoch })` names the dialog from the row; a refusal comes to `onActionRefused` with the current epoch. `escape()` stops the turn and takes back every message no engine has taken yet (`RETURNED_BY_ESCAPE`). A refusal that would only repeat holds the session in `error` with its `refusal`: `invalid-token` (close 4001) waits for `reauthenticate(token)`, `not-found` and `parked` for `conversation.startNew()`/`retry()`, `configuration` (the server refused the session's configuration and keeps the socket) for a fixed configuration and `conversation.retry()`, `wire` for an updated client or server. The KaminADE host reads `session:error` through the same classifier (`session/session-error-frame.ts`). |
| `SessionError`, `SessionErrorCode`, `WaitOptions`, `WaitSignal`, `READY_WAIT_MS`, `ASK_WAIT_MS`, `SETTLED_WAIT_MS`, `HISTORY_REQUEST_MS` | How every wait ends. `ready`, `ask`, `settled`, `history.olderPage` and `history.segmentPage` take `{ timeoutMs, signal }` and reject only with a `SessionError` whose `code` is `timeout`, `aborted` (the signal), `closed` (`close()`; its message is `CLOSED_WARNING`), `refused` (`ready`: a refusal that would repeat, with `refusal`), `returned` (`ask`: the message came back, with its warning), `changed` (an `ask` or a page request whose conversation the session left: `conversation.startNew()` or the server moving the session to another conversation; the first naming of a new conversation and a reconnect to the same one are not a change), `unsent` (no open session) or `invalid` (a history page whose range, positions or records do not have the protocol's shape: records must be a list of objects; an empty history is `records: []`, never an error; blocks of any kind are kept). An aborted `ask` rejects immediately, even behind another question. Its timeout starts when its turn comes. Abort or timeout withdraws text still waiting for a connection. Once the socket may have taken it, only the wait ends. Use `escape()` to stop the turn and return unsent questions. Each wait settles once and removes its listeners and timer; after `close()` no timer of the session is left. |
| `AssistantReply`, `TurnChange`, `TranscriptRecord`, `ContentBlock`, `recordText` | The engine's answers. `onReply` hears a reply as it streams (`final: false`) and as it is committed to the transcript (`final: true`). An engine may write one message as several records (one per block, the same message id): each new record is joined to the message (`session/assistant-parts.ts`, the same assembler the chat view uses) and the message comes again, whole so far; a repeated or replayed record adds nothing; `replayed` marks one from the history replay after a (re)connect; subagent messages are not replies. `onTurn` hears a turn start and end. Records of history pages are `TranscriptRecord`s, the transcript model the server writes (`session/transcript-model.ts`, also `@kamin/bridge-contracts/jsonl-types`); a `ContentBlock` is one of its kinds: text, thinking, tool use, tool result, image, attachment, tool reference. A block of a kind the model does not name yet still arrives; keep it. `recordText` joins a record's text and thinking blocks. `notes` are Claude's notes on its work between tool calls: its journal keeps them as thinking, so `thinking` has them too. |
| `INVALID_TOKEN_NOTICE`, `NOT_FOUND_NOTICE` | The errors of those held states. |
| `CLOSED_WARNING`, `CHANGED_WARNING`, `HOLD_WARNING`, `RECONNECTING_REFUSAL`, `RETURNED_BY_ESCAPE`, `UNREADABLE_REFUSAL` | The warnings a returned or held message's receipt carries (`UNREADABLE_REFUSAL`: the server's submission format cannot carry the message). |
| `SubmissionUpdate`, `ActionRefusal`, `Unsubscribe` | A message row as receipts report it; a refused row action; a listener's remover. |
| `WIRE`, `WireChannel`, `WireRefusal` | The wire number of each Bridge channel this build speaks. The session opens with `WIRE.session` and the server answers with the number both speak; a server without a number (1.0.182 and older) speaks 1. A server answering with a wire this client cannot read, or refusing the client's, holds the session in `error` with refusal `wire` (`ready` rejects `refused`) and its message says which side to update. |
| `ACTION_NOT_SENT` | The warning of a refused row action that did not reach the server while connected. |
| `ToolCallHandler`, `ToolCallContext` | The `toolCall` option: one client tool call, with a `signal` the server's withdrawal aborts and the `sessionId` that asked. Each request id runs once; its outcome is re-sent until that server session acknowledges it. |
| `SessionSocket`, `SocketListener`, `SocketFactory`, `webSocketFactory`, `webSocketPort`, `WebSocketLike`, `WebSocketConstructor` | The transport port and the standard WebSocket adapter (`webSocketPort` over sockets the caller makes). |
| `BridgeSession.history` (`SessionHistoryView`, `HistoryAnswer`, `HistoryPage`, `HistoryStatus`, `SegmentIndex`) | Paged history of a session: `olderPage(beforePos)` and `segmentPage(fromTs, toTs)` resolve with their page (identical open requests share one network request and its answer; each call keeps its own signal and deadline); `older`/`segment` only ask, `onPage`, `onStatus`, `segmentIndex`, `replayComplete`. Pages go to listeners once; no records are kept. A new or changed conversation drops the index and reports a compacted status at once. |
| `BridgeSession.conversation` (`ConversationView`, `IDENTIFIED_WAIT_MS`) | The conversation the session is bound to: `id`, `identified(options)` (a bounded wait for the id the server names), `startNew()`, `retry()`. It runs the same identity rules as a KaminADE tab. |

The second public entry, `@kamin/bridge-client/http`, is the server's HTTP API.
A chat client that never imports it does not carry it.

| Export | What it is |
| --- | --- |
| `BridgeHttp`, `BridgeHttpOptions`, `HttpFetch`, `HttpRequest`, `HttpResponse`, `HttpBody`, `HttpAnswer` | The server at an origin. `pinned` keeps every route on that origin, with no redirects. The token goes only to `/api/sync/` routes. `maxBytes` bounds a body. A deadline also covers reading the body. `fetch` defaults to the runtime's. Methods: `call` and `callResponse` (a declared route by name), `request`, `serverFetch` (never throws), `fetchResponse`, `createToken` (a `BridgeToken`), `serverVersion` (a `ServerVersion` or null). The request's own `signal` and `redirect` are kept (pinned still refuses redirects); the deadline and every listener end with the body. `bearer` authorizes every route the call does not authorize itself; `timeoutMs` is the default deadline; `session` sends a page's cookies. A string body is sent as JSON unless the caller names its type. |
| `HTTP_ROUTES`, `HttpRouteName`, `HttpRoute`, `HttpMethod`, `RouteCall`, `RouteArgs`, `RouteParams`, `RouteQuery`, `routeTarget`, `HttpInit`, `HttpForm` | Every HTTP route a Bridge client calls, by name: its method and path, `:name` params filled encoded, the query appended. A route served by the browser workspace host is marked `host: 'workspace'`. A multipart `form` body reaches only a fetch that takes one (the runtime's). |
| `HttpError`, `HttpFailure`, `BridgeToken`, `ServerVersion` | Why a request failed: `reason` is `status` (with the server's `status`, error text and `body`), `invalid-answer`, `too-large`, `timeout`, `aborted` or `transport`. `request` throws it only when no answer came; an error status is an answer. |
| `deleteConversationOnServer`, `DeletionResult`, `DeletionServer`, `DeletionConnection` | Delete a conversation by the token. A `not-found` answer counts as deleted. A server older than the route also answers 404, and only there is the chat connection used. A confirmed deletion also drops the conversation from the server's statistics (best effort, not awaited). |
| `exportTranscripts`, `Transcript`, `TranscriptProgress`, `TranscriptSink`, `ExportResult` | Every transcript of the token, in byte ranges into the caller's sink. The size is frozen at the first range. A range that is longer than asked, ends early or shrinks fails that transcript, never the export. |

Use `@kamin/bridge-client/protocol` when implementing an adapter. It provides
`ClientMessage` for typed socket frames, `WIRE` and `agreeWire` for negotiation,
and the same engine descriptions and permission rules the hosts use. A normal
chat client can leave negotiation and delivery to `BridgeSession`.

For a workspace adapter, use `ReconnectSchedule`, `RECONNECT_BASE_MS` and
`SOCKET_OPEN_TIMEOUT_MS` from `/protocol` with the socket port from the root.
A client that restarts for an update closes its sockets with `UPDATE_CLOSE_CODE`: the server
then waits five minutes for it. After any other close it interrupts a chat that still works
75 seconds later, unless the client declared no tools.
The `/http` entry exports `HttpClient` and `WORKSPACE_ROUTES` for the workspace's
cookie session and preview. The browser client uses these public entries.

The public entry `@kamin/bridge-client/transcript`, is the transcript wire model: the
tool name without its MCP server prefix (`stripMcpPrefix`), the
record and block types (`JsonlEntry`, `ContentBlock` and its kinds, `JsonlStatus`) and the
pure rule that grows a streaming message by a delta (`appendStreamingText`, `StreamingTextDelta`,
`STREAM_STUB_TTL_MS`). `@kamin/bridge-contracts` re-exports it (`jsonl-types`,
`streaming-delta`), so the shared contracts depend on a supported entry of this package, never on
its internal paths; `scripts/pack.mjs` resolves and runs it from the tarball.

Use `assistantBlocks(record)` when combining replies. It wraps a string
in a single text block and returns an existing block array unchanged. Treat the
result as read-only if you still need the original snapshot. For a string,
`appendStreamingText` accepts only text deltas at block index zero.
When supplied, `offset` counts UTF-16 code units in the block before the append.
A gap or duplicate returns `false` and leaves the block intact. Replace the
entry on the next full snapshot. Older peers can still omit `offset`.

To restore input history, call `inputPrompts(entries, status.earlierPrompts)`.
Its `texts` array holds up to `PROMPT_LIMIT` (100) recent prompts in chronological
order, with consecutive duplicates collapsed and without the paths of files sent
along (`attachmentKinds`). The optional `EarlierPrompts`
snapshot supplies the texts from before the opening page. Rows with `_pos`
below its `before` boundary are skipped when older pages arrive.
`hasCliXmlTags(text)` recognizes messages made entirely of known CLI elements.
It returns `false` when ordinary text surrounds a quoted element.

To restore agent cards, feed the original ordered records to the index before
folding assistant messages for display. Keep one index per conversation.

```ts
import { AgentHistoryIndex, orderEntries, type JsonlEntry } from '@kamin/bridge-client/transcript'

function agentCards(records: readonly JsonlEntry[]) {
  const agents = new AgentHistoryIndex()
  for (const row of orderEntries([...records])) agents.add(row)
  return agents.links()
}
```

### The rows a chat shows

`@kamin/bridge-client/chat-view` turns stored records into the rows a chat shows; Bridge's own
page draws exactly these. The records of one message become one row, calls in a row one burst,
rows only the model reads are left out, and the steps of each turn fold into one row that knows
how long the turn worked without the waits on the person. Nothing here draws or keeps a screen.
A call that ended without a result says why in words for the person (`ToolResult.unfinished`).
A question or a plan answered after its call had ended is `answeredLater`: its answer is a later message,
so draw no result for it. `askedCall` finds the one question or plan of a burst, `askedRow` gives its
name and what the person decided in a few words.

```ts
import { displayRows, isTurnSteps, RenderModels, workedMs, workedText, type ChatRow } from '@kamin/bridge-client/chat-view'
import { orderEntries, type JsonlEntry } from '@kamin/bridge-client/transcript'

const models = new RenderModels() // one for all the chats of a view

function chatRows(chat: string, records: readonly JsonlEntry[], version: number, working: boolean): ChatRow[] {
  const rows: ChatRow[] = orderEntries([...records])
  return displayRows(models.get(chat, rows, [], 0, version), rows, undefined, working, {}).rows
}

function stepsLine(row: ChatRow, now: number): string | undefined {
  return isTurnSteps(row) ? `${row._turnSteps.steps} steps, ${workedText(workedMs(row._turnSteps, now) ?? 0)}` : undefined
}
```

Raise `version` when a record is added, removed or replaced, not when a streaming answer grows by
text. The steps a row stands for are its `_stepEntries`. For a compacted chat pass its parts
(`{ from, to }`) and the index of the shown one in place of `[]` and `0`. Call
`models.drop(chat)` when the chat closes. `foldTurnSteps` folds rows you grouped yourself;
`turnEndNotice` reads why an engine ended a turn, `turnRetry` what to send again.

To add records to the rows you hold, and to show an answer while it streams:

```ts
import { growAnswer, mergeRows, renewStubs, retireStubs, showSnapshot, type ChatRow, type SeenRows } from '@kamin/bridge-client/chat-view'
import type { StreamingTextDelta } from '@kamin/bridge-client/transcript'

let rows: readonly ChatRow[] = []
const seen: SeenRows = { uuids: new Set(), keys: new Set() }

/** Stored records: repeated ones are left out, the parts of one answer join. */
function onStored(batch: readonly ChatRow[]) {
  rows = mergeRows(rows, batch, { seen, older: false, onRepeat: () => {} })?.rows ?? rows
}

/** The `entry` of a `streaming:entry` frame: a snapshot opens each block. */
function onSnapshot(snapshot: ChatRow) {
  rows = showSnapshot(rows, snapshot, Date.now())?.rows ?? rows
}

/** `streaming:delta` frames: the text between the snapshots. */
const grown = new Set<string>()
function onDelta(delta: StreamingTextDelta) {
  if (growAnswer(rows, delta)) grown.add(delta.msgId)
}

/** Once for each frame you draw, for any number of deltas. */
function onFrame() {
  rows = renewStubs(rows, grown, Date.now()) ?? rows
  grown.clear()
}

/** Every few seconds while something streams: drops an answer the engine gave up on. */
function onTick() {
  rows = retireStubs(rows, Date.now()).kept ?? rows
}
```

The stored record of an answer takes the place of the streamed one by itself. When you remove rows,
rebuild `seen` from what is left, or a replay cannot bring them back.

The same entry keeps the agents and teams of a chat, on every engine:

```ts
import { createAgentTree, joinFinishedAgents, partitionAgents, readAgentRecords, takeFinishedAgents, type AgentInfo } from '@kamin/bridge-client/chat-view'

const tree = createAgentTree() // one for each chat
let finished: AgentInfo[] = []

function onRecords(records: readonly unknown[]) {
  readAgentRecords(tree, records)
  const { active, completed } = partitionAgents(tree, finished)
  return { running: active.count, done: completed.count }
}

// Finished agents stay in the tree until you take them.
function settle() {
  finished = joinFinishedAgents(finished, takeFinishedAgents(tree).finished)
}
```

`readAgentRecords` needs the records in order. For a replay, whose batches come newest first, use
`AgentReplays`: `begin`, `stage` each batch, then `finish` gives the whole tree. `adoptChildIndex`
adds what the server's index of children knows (their models, their own agents, how they ended), and
`adoptChildTranscript` the same from an open child transcript. `addAgentRecords` keeps the recent
part of the agents' own files within a fixed budget. An agent that ended because the chat moved to
another engine says so in `endReason`; pass `createAgentTree` a function that names the engines.

And the plan and the todo list the model keeps:

```ts
import { createPlanReader, createTodoReader, type ChatRow, type TaskHistory } from '@kamin/bridge-client/chat-view'

const plan = createPlanReader() // one of each for each chat
const todos = createTodoReader()

function lists(rows: readonly ChatRow[], history: TaskHistory | undefined, unchanged: number) {
  return { plan: plan.read({ rows, history, unchanged }), todos: todos.read({ rows, history, unchanged }) }
}
```

`unchanged` says how many of the first rows are those of the last read; without it everything is read
again. `history` is `lists` of the server's segment index: a list written long ago is not among the
rows of a long chat. A change shows at once and is taken back when its result is an error.
`projectTaskRows` cuts rows to what these readers need, for a view that shows only the lists.

The `transcript` entry provides `lineEngine` and `historyModel` for model labels,
`TranscriptClaims` to avoid reusing a row for two sends, and `QuestionLedger`
to restore unanswered cards when a tab reconnects. `LeftQuestions` of the `host`
entry keeps, in a store of yours, the questions and plans of chats whose tab closed: `leave` them
with the tab, show those of `of(chat)` in its next tab, and pass every page event
to `observe`, which drops the answered ones. A card shown without its call goes on
`tab.leftCards.hold(requestId, asked(kind, input), withdraw)` (`asked` is of this entry): when the
person writes something else to the chat, here or in the history that arrives, `withdraw` ends it.
A `SessionTab` does this for its plans, and sends their approval or refusal as a message.

A transcript reader can pass the stored records and its own `PendingSubmission[]`
to `pendingSubmissionRows(records, sends)` from the same entry. It returns
`PendingSubmissionRow[]` for display. Pass these rows to
`mergeSubmissionRows(records, pending)` to keep an idle send above its first
streamed answer and active-turn sends at the end. The projection leaves the
records and receipts unchanged. Only a delivery receipt can commit a send.
When matching by text, the queue follows journal order and claims each record
once. A recorded submission ID takes priority over identical text.

Internal entries, for this repository only and not covered by
`CLIENT_API_VERSION`: `@kamin/bridge-client/host` (everything above plus the
session machine — `SessionCore`, `SessionLink`, `SubmissionDesk`, its queues,
the identity machine, frames, reconnect and liveness policy values, transcript
rules — and a tab's host pieces), `@kamin/bridge-client/node` (the Node storage
of transcript copies and downloads, the executor journal's file store, and the
session socket over the `ws` class the host passes: `nodeSocketFactory(WebSocket)`), and
the `session/*`, `transport/*` and `host/*` module paths.
`BridgeSession` is the simple policy: it resumes the known conversation after
every reconnect and denies client tool calls unless `toolCall` answers them.
A listener that throws never stops the session: the error goes to
`onListenerError` listeners (else `console.error`) and the other listeners and
the session's own work (confirming the session, sending held messages) go on.
Hosts with their own policy (conversation identity choices, permissions, views)
compose `SessionLink` and `SubmissionDesk` from `/host` as the KaminADE connection manager does.

There is deliberately no notifications port. When and how to tell the person something is each client's own UI choice: a toast, a badge, a sound, a system notification or nothing. The library already raises every event such a choice needs, and a client renders them itself:
- `onState` and `SessionState` (with `refusal`);
- `onReceipt` and its warnings;
- `onActionRefused`, `onTurn` and `onReply`;
- the `SessionError` of each wait.

A port would only fix one presentation inside the core.

## Versioning

Four numbers, each for its own thing:

- the package version (the tarball name): the Bridge server release it was built with;
- `CLIENT_API_VERSION`: this package's API, below;
- `SUBMISSION_WIRE` (from `@kamin/bridge-submissions`): the newest submission format
  this client reads; it goes in every session start and the server answers with the
  format it speaks, so an older server is still understood;
- `CLIENT_STREAM_PROTOCOL` (`/host`): the session stream protocol the start asks for
  (`protocolVersion`); a server that does not know it sends whole snapshots.

`CLIENT_API_VERSION` is `10` (10: see below). Adding an export, an optional option or a new
frame field keeps it. Removing or renaming an export, changing a documented
result, state or error, or making an option required raises it, in the same
change as every consumer in this repository. The source manifest stays `0.0.0`;
the release tarball carries the Bridge server version of its release.

- 2: the root entry narrowed to the public chat API; the session machine moved to `/host`.
- 3: `onMessage` hears only admitted frames, `settled` rejects on close, `close-dialog` needs its `dialogEpoch`.
- 4: waits take `{ timeoutMs, signal }` and reject with `SessionError`, `SessionState` is a union, `history` and `conversation` are narrow views, history records are typed, `ask`/`onReply`/`onTurn`.
- 5: submission frames follow the shared contract and the format the server states at
  session start. A receipt outside the contract no longer reattaches the session: it is
  read without its failing fields, or skipped when it names no message (`/host`:
  `readFrame` returns `ok` with `dropped`, or `skipped`, instead of `malformed`). A message
  the server's format cannot carry comes back with `UNREADABLE_REFUSAL`; an action it lacks
  reports `ACTION_NOT_SENT`; `DeskHost.send` returns whether the frame was sent.
- 6: `TranscriptRecord` and `ContentBlock` are the transcript model.
- 7: a message written as several records comes to `onReply` again, joined, as each
  record commits (it came once, with the first record only); `ask` rejects with
  `changed` when the session leaves the conversation that took the message, sends
  nothing for an aborted or closed wait, and a local command answer names the bound
  conversation.
- 8: the `./transcript` entry (added). A malformed history page fails its request with `invalid` (it was handed on as a page);
  identical page requests keep their own signal and deadline; `createToken` returns a
  `BridgeToken` and `serverVersion` a `ServerVersion` or null; `request` and the methods
  above it throw `HttpError` with a `reason`; `fetchResponse` keeps the request's signal and
  redirect; an export counts a transcript only when its sink read it whole. Added:
  `conversation.identified()`.
- 9: a configuration the server refuses holds the session in `error` with refusal
  `configuration` (ready() rejects with `refused`; it waited until its timeout); a
  conversation change ends the running turn and forgets the old conversation's replies;
  `ask()` calls go one at a time and a thinking-only turn answers with its thinking; a
  tool call's id stays taken while its outcome waits for the acknowledgement; the tool
  handler gets a `ToolCall` (a call that names no tool is denied) and `start` returns
  `SessionStartFields`. Added: `ToolCall`, `SessionStartFields`, `StartFrameFields`.
- 10: every channel names its wire (`WIRE`): a session the server or this client cannot
  speak ends with refusal `wire` and a `WireRefusal`, and `request` and the methods above
  it throw `HttpError` with reason `wire` when the server's HTTP wire is not ours. A peer
  that names no wire (1.0.182) reads as wire 1. Added: `resolveToken`, `TokenOwner`.

## Rules

- No import of an app (`server`, `extension`, `webview`, `workspace`);
  the import gate (`scripts/ci/bridge-app-imports.mjs`) forbids it.
- The root API and `session/` use no runtime global beyond `runtime.d.ts`,
  Node built-in or DOM. The portable type check and browser bundle test
  (`test/portability.test.ts`) enforce this; `host/` is checked by the Node hosts.
- No dependency besides `@kamin/bridge-submissions` and `@kamin/bridge-elicitation`.

Tests: `test/*.test.ts`, run by the extension suite (`npm test` in `extension/`).
