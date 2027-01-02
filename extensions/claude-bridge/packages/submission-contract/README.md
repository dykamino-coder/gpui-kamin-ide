# Submission wire contract

`submission-wire.ts` and its exhaustive runtime schemas in
`submission-validation.ts` define the shared network contract. Application
message unions refer to these types. `SubmissionClientState` belongs to the
host; `SubmissionPresentation` belongs to the view. Neither is a wire format.
The neighboring `@kamin/bridge-contracts` package holds other pure contracts
(permissions, tools, capabilities and workspace messages), which do not belong
to the submission lifecycle. Both packages use source aliases, without npm
`file:` dependencies.

## Formats, negotiation and what a reader does

`wire-version.ts` lists each format's values (`SUBMISSION_WIRE_VALUES`); the
current unions are the newest format's. A released format never changes: a
new state, action or kind goes into a new format, and a new state names its
fallback for older peers in `STATE_FALLBACK` (the type requires it).

Negotiation, once per connection: the client states the newest format it reads
in `session:create`/`session:resume` (`submissionWire`), the server states its
own in `session:created`/`session:started`. A peer that states nothing
(1.0.180 and older) reads format 1. Each side writes only what the other reads
(`encodeSubmissionFrame(frame, peer)`): a receipt state the peer lacks becomes
its fallback, a kind it lacks is left out, an action it lacks is not sent and
its row says so.

What a reader still receives from outside its format (`readSubmissionFrame`),
in both directions:

- An unknown key is ignored, nested keys included.
- A request or action with an unknown value, a newer `wireVersion` or a wrong
  type is refused for that message only, with `{ type, id, text, field,
  reason }`. The server answers it with a typed refusal the sender acts on: a
  send comes back as `rejected` with its text (the client returns it to the
  composer), an action as `actionRejected`, an anonymous one as a non-fatal
  `session:error`. The session and the socket stay.
- A receipt is read tolerantly: a field that fails (a newer state or kind, a
  newer `wireVersion`, a wrong type) is left out and named in `dropped`; the
  row keeps its previous state and settles on the next receipt. A receipt
  without its `id` is skipped. The client counts both and reports each field
  once; it never reattaches for them.
- Only a frame that is not JSON or not a message may close the socket, and the
  reason is logged.
- A receipt the server builds that fails its own contract is sent without the
  failing field (so the row still settles) and the field is logged; one
  without an id cannot be sent and is logged.

The advisory `submissionContext` of a send is dropped when malformed, as the
1.0.179 server did. Frames of other families (`session:create`,
`client-elicitation:*`, `jsonl:*`, ...) pass the submission boundary
unchanged and keep their own checks. Errors and logs name the field, never its
value. `normalizeSubmissionFrame` is the strict conformance check of the
current format, used by tests and fixtures, not by a reader on the wire.

Only these three frame types have runtime validation. Adding another family
follows the same order: its schema in a contract package (the `Schema<T>` type
keeps it complete), a tolerant reader that refuses one message instead of the
connection, the value sets in a format table, a stated format in the session
start when it may grow, and literal fixtures of the released shape.

Required fields below have no default. Optional fields remain absent; parsers
do not invent empty strings, arrays or false values. **No known network field
accepts `null`.** An absent receipt field makes no new assertion about that
field; consumers retain their existing patch semantics. Empty strings and
empty arrays are explicit values, except for an empty `submissionId` on a send.

| Event | Required fields | Optional fields and absence |
| --- | --- | --- |
| `session:submitText` | `type`, `data: string` | An absent or empty `submissionId: string` makes each send anonymous and independent. Escape cannot return an anonymous send to the composer during preparation, so it stays queued and is sent once when the hold clears. `submissionContext.original`: no restorable original draft when absent; a malformed context is dropped and the send kept, as the 1.0.179 server did. |
| `session:submission-action` | `type`, `id: string`, `action` | `dialogEpoch: string`: no dialog generation guard when absent. |
| `session:submission` | `type`, `id: string` | `sessionId: string`: absent on a refusal made before any session exists (the socket's chat); 1.0.179 servers send such refusals too. The receipt fields below; absent fields do not clear existing state. |

Actions: `cancel`, `push`, `interrupt`, `steer`, `close-dialog`, `dismiss`.
States: `queued`, `sending`, `native`, `read`, `cancelled`, `uncertain`,
`fallback`.

| Receipt fields | Meaning |
| --- | --- |
| `text`, `state`, `uuid`, `createdAt` | Submitted text, lifecycle state, engine acknowledgement and nonnegative finite timestamp. |
| `cancelable`, `retryable`, `capable` | Explicit capability flags; absence does not grant a capability. |
| `warning`, `notice`, `navigation`, `dialogEpoch` | Optional user guidance and guarded dialog generation. |
| `rejected`, `restore`, `actionRejected` | Refusal of a send, its original draft, or refusal of an action. |
| `afterMessage` | The answer (`message.id`) the engine was writing when it took this command. What only the receipt keeps, such as a side question, stands right below that answer in every view. |
| `left` | The chat went on to another conversation (`/clear`, `/resume`): nothing of this receipt is shown any more. |
| `takenBack` | With `rejected`: the person took the message back (Escape, Cancel). |
| `known`, `snapshot`, `receiptMissing`, `committed` | Reconnect inventory, replay marker, missing retained receipt and successful input commit. `id: ''` with `known` is the inventory frame, not an anonymous receipt. |
| `receiptWindow` | Opaque generation on capability and inventory frames. Within one session, equal generations prove that no previously tracked ID has fallen out of the inventory. Missing or changed generations give no such assurance. The generation is kept while the chat sleeps, and the inventory is sent whenever a chat is opened or woken, so a new session answers for messages that left for the former one. |
| `turnInterrupted` | With `known`: the chat's last turn was cut because its client was gone or its app was closed. The outcomes of all its messages follow, then the same inventory under a new generation. A client does not send what waited there by itself; it goes back to the person. |
| `localResponse`, `localResponseKind`, `localResponseEngine`, `localResponseTitle` | Server-generated local command response; kind, when present, is `session-help`. |

A network draft requires `text` (at most 2,000,000 characters) and
`attachments` (at most 64). Every attachment requires `path`, `name` and `ext`
strings; `path` must be nonempty. Only uploaded references are
serialized. Client `dataUri` preview data is discarded. Navigation requires
`title` and `detail`; optional choices require `label` and `command`.
`restore` requires `requestId`, `draft`, `acknowledge`; `restoreGrant` requires
`requestId`, `draft`. Receiving or replaying an offer never edits a draft.
`snapshot: true` describes history; it must not replay a draft return or a
local response. An absent inventory is not an empty inventory.

The client-only `kept: null` clears a host retention claim. That is the only
explicit null in the submission model and never crosses the network. Host
`engine`, `kept`, `fallbackQueue` and view `preview`, `truncated` are removed
by the shared serializer. `WorkspaceDraft` may retain local preview data;
`SubmissionDraft` cannot.

## Compatibility checks

`legacy-1.0.179.ts` freezes the released wire surface from tag
`kaminide-v1.0.179`, which 1.0.180 kept unchanged. Do not update it to
accommodate a new required field. `refusedWireCases`, `degradedReceiptCases`
and `unusableReceiptCases` hold what a newer or faulty peer sends;
`server/src/core/pty/session-wire.e2e.test.ts` and
`packages/client/test/wire-evolution.test.ts` check what the other side then
does (message refused or returned, row settled, session and socket kept).
`wire-fixtures.ts` contains literal JSON, separately from the serializer, and
typechecks each example against both released and current declarations.
Server, extension, webview and workspace tests read the same examples in both
directions: released JSON through the current parser, and current output
against the released JSON. Invalid fields and unknown versions are checked
at runtime; extra optional fields remain compatible. The extension tests also
exercise its real inbound dispatcher. The existing receipt fixtures exercise
queue retention and reconnect reconciliation across those applications.
