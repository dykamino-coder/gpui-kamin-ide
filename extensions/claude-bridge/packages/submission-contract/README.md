# Submission wire contract

`submission-wire.ts` and its exhaustive runtime schemas in
`submission-validation.ts` define the shared network contract. Application
message unions refer to these types. `SubmissionClientState` belongs to the
host; `SubmissionPresentation` belongs to the view. Neither is a wire format.
The neighboring `@kamin/bridge-contracts` package holds other pure contracts
(permissions, tools, capabilities and workspace messages), which do not belong
to the submission lifecycle. Both packages use source aliases, without npm
`file:` dependencies.

## Version and boundary rules

All three messages accept optional `wireVersion: 1`. Absence means version 1,
including the unversioned 1.0.179 release. Any other value is rejected before
dispatch. Writers omit the version by default so previous peers receive their
existing format. Unknown optional keys are ignored, including nested keys;
they do not close the connection. Malformed known fields reject the frame,
except the advisory `submissionContext`, which is dropped. Frames of other
families (`session:create`, `client-elicitation:*`, `jsonl:*`, ...) pass the
submission boundary unchanged and keep their own checks.
Validation errors contain no conversation content.

Required fields below have no default. Optional fields remain absent; parsers
do not invent empty strings, arrays or false values. **No known network field
accepts `null`.** An absent receipt field makes no new assertion about that
field; consumers retain their existing patch semantics. Empty strings and
empty arrays are explicit values, not absence.

| Event | Required fields | Optional fields and absence |
| --- | --- | --- |
| `session:submitText` | `type`, `data: string` | `submissionId: string`: legacy anonymous send when absent. `submissionContext.original`: no restorable original draft when absent; a malformed context is dropped and the send kept, as the 1.0.179 server did. |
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
| `known`, `snapshot`, `receiptMissing`, `committed` | Reconnect inventory, replay marker, missing retained receipt and successful input commit. `id: ''` with `known` is the inventory frame, not an anonymous receipt. |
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
`kaminide-v1.0.179`. Do not update it to accommodate a new required field.
`wire-fixtures.ts` contains literal JSON, separately from the serializer, and
typechecks each example against both released and current declarations.
Server, extension, webview and workspace tests read the same examples in both
directions: released JSON through the current parser, and current output
against the released JSON. Invalid fields and unknown versions are checked
at runtime; extra optional fields remain compatible. The extension tests also
exercise its real inbound dispatcher. The existing receipt fixtures exercise
queue retention and reconnect reconciliation across those applications.
