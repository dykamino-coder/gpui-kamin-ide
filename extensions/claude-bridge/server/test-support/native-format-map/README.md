# Native history format map

This tool inventories client declarations and observed native records. It does not
prove that another client can resume a transferred conversation.

The managed snapshot covers Claude Code 2.1.354, Codex 0.179.0 and
Antigravity 1.6.1. Claude's current fingerprint and message/resume observations
are separate from its historical 2.1.336 static baseline. The embedded registry
extractor cannot reconstruct that baseline from 2.1.354. See
[the review](data/COMPARISON.md) for limits on coverage. The image label
identifies the input set. It does not denote a published build.

## Inspect one installed client

Run from the server directory with a trusted configuration. The following command
reads the Antigravity binary named in the configuration and invokes its version
command. It needs no account, conversation files, Claude installation or Codex sources.

```sh
npm run native-format-map -- inspect --engine antigravity --config test-support/native-format-map/data/image.json --out agy.json
```

Use the engine name codex with matching Rust source and archive paths, or claude
with a supported embedded transcript module. Output contains the selected
client's declarations, fingerprint and extraction boundaries. Only a full
snapshot can establish coverage against a corpus.

## Commands

Run from the server directory with the existing npm dependencies, inside an
isolated Linux container containing the clients. No account is needed to inspect
code. Supply the exact Codex release source/archive and a private corpus manifest.

```sh
npm run native-format-map -- snapshot --config capture.json --out snapshot.json --mapping-out candidate.json
npm run native-format-map -- diff before.json after.json --mapping data/mapping.json --out diff.md --json diff.json
```

Paths above are caller paths; repository data is under
`test-support/native-format-map/data`. `data/image.json` is a capture configuration
example. Add `"corpus": "/inputs/corpus-manifest.json"` for private evidence.
The source and archive paths are unused by the runtime `check` command.

One command measures two complete captures, client hashing, corpus processing,
comparison and report generation (clients and source archives already installed):

```sh
npm run native-format-map -- diff --capture-before before-config.json --capture-after after-config.json --before-out before.json --after-out after.json --mapping mapping.json --out diff.md --json diff.json
```

Exit 0 means structural/coverage checks passed; 1 means insufficient evidence or
review required; 2 means extraction/configuration failed. Missing scenarios make
even an empty diff red. `snapshot` writes its partial result before returning 1.

```sh
npm run native-format-map -- check --config test-support/native-format-map/data/image.json --check test-support/native-format-map/data/managed-cli.json
npm run native-format-map -- diff before.json after.json --mapping mapping.json --out review.md
npm run native-format-map:decisions
npm run native-format-map -- decisions --verify
```

The diagnostic check is explicitly invoked with `npm run native-format-map:check`
in an inspection environment containing the clients and repository data. Production
image builds do not run it or include the diagnostic JSON. It checks installed
bytes, not an environment variable or package manifest. Add `--mapping mapping.json`
to `check` to enforce the separate translation review gate.

## Text markers

An engine also wraps text in tags (`<agent-message from="…">`, `<system-reminder>`,
`<wake>`) and stores it under the user role. The record types do not mention them, so
`check` compares the tag names in the installed clients with `data/markers.json` too:

```sh
npm run native-format-map -- markers --config test-support/native-format-map/data/image.json
npm run native-format-map -- markers --config … --journals /path/to/stored/chats
npm run native-format-map -- markers --config … --out test-support/native-format-map/data/markers.json
```

Every name has one decision per engine. `chat` names the row a stored envelope draws
(`human`, `teammate`, `task`, `system`), and `markers.test.ts` holds the chat's classifier
to it. `modelOnly` is prompt parts and tool output, `unrelated` is markup the client only
reads or highlights. A new name fails `check` until it has a decision; the unit suite fails
when the snapshot moves to another client version and this file does not. `--journals`
lists names that open stored user text without a decision, and prints names only.
`--out` records a new client version; it never decides about a new name.

Limits: names are read from closing tags, tags with attributes and the client's own tag
patterns. A name assembled at run time leaves no trace in the binary; `--journals` is the
check for those.

## Per-field Bridge decision tables

Every definition and field in `data/managed-cli.json` (across Claude, Codex
rollout + app-server `ThreadItem`, and Antigravity protobuf + `transcript_full.jsonl`)
carries an explicit Bridge decision (`show`, `process`, or `skip`) in
`data/decisions/{claude,codex,antigravity}.json`.

Do not edit `data/decisions/*.json` by hand. Maintain human decisions in the
compact overrides file `data/decision-overrides.json` and regenerate the tables
deterministically with:

```sh
npm run native-format-map:decisions
```

Pass `--verify` (`npm run native-format-map -- decisions --verify`) to confirm
that committed decision tables match the generator output byte-for-byte with no
broken `codeRef`/`chatRef` paths, no uncovered/obsolete fields, and no
show/process → skip contradictions between a field and its referenced definition.
The unit suite (`native-journal-coverage.test.ts`) enforces these checks on
every test run.

## Evidence and boundaries

- Claude: inspect the embedded JavaScript using the TypeScript AST; trace
  append/JSON serialization backwards through arguments, wrappers, builders,
  spreads and branches, and extract envelope/message/usage shapes into
  `metadata.writerSchema`. Resume readers/registries are separate evidence.
  Imported builders, dynamic calls and unproven aliases remain analysis boundaries.
  Minified binding resolution is conservative; this is a partial static analysis.
- Codex: read the exact `rust-v<version>` release archive and verify the working
  source bytes against it. Start at native `RolloutItem`, `EventMsg` and their
  reachable declarations, and separately extract `app-server::*` (`ThreadItem`,
  `ItemStartedNotification`, `ItemCompletedNotification` and reachable types)
  from `codex app-server generate-json-schema --experimental` on the pinned
  binary because live chat consumes app-server items while transfer writes
  `ResponseItem`. Retain serde/cfg syntax and writer-selection functions from
  history/rollout/thread-store. This is a Rust syntax reader, not rustc: custom
  serialization, cfg evaluation, ambiguous imports and opaque JSON remain
  explicit boundaries.
- Antigravity: recover full embedded FileDescriptorProto bytes, including options,
  reserved metadata, proto3_optional and unknown wire fields. Keep reachable
  messages/enums, all step enum values and legacy payloads. Also extract the
  compiled Go reflection structs for `transcript_full.jsonl`
  (`transcript::chatconverters.stepSummary`, `toolCallSummary`, `mediaSummary`)
  and the conversation SQLite schema (`metadata.sqliteSchema`) directly from the
  `agy` ELF64 binary. Compare protobuf fields by number; names/jsonName, types
  and cardinality also affect JSON. Dynamic Any resolution and observed unknown
  fields/enums are separate from static closure. The descriptor boundary is
  inferred from embedded wire framing and validated anchors.

All three adapters feed the same snapshot, corpus, dependency and diff machinery.
Evidence is `code`, `sample` or `both`. Sample absence is not a removed field.
Source hashes invalidate dependent translation decisions conservatively, even
when the changed source also affects unrelated declarations. Direction fingerprints
include the source closure, the recipient's complete definitions and source hashes,
and LF-normalized production Bridge core/shared sources (excluding diagnostics,
fixtures and tests). Recipient reachability
is conservative until the follow-up transfer audit.

Private corpus manifest (`schemaVersion: 1`, `files: [...]`) entries contain:
`path`, `engine`, `version` (or `unknown`), `origin` (`native-history`,
`cli-transcript-input`, `bridge-output`, `unknown`), a non-sensitive `provenance`
identifier, file `sha256`, `scenarios`, and `format` (`jsonl`, `json-array`,
`native-step-hex-array`). Origin is attested by the collector, never guessed from
record shape. Scenario labels require collector evidence; the tool cannot prove
that a label is truthful. Each JSONL line is handled independently; rejected lines
and files are counted. Unknown tags are retained as diagnostics. Each observed
copy retains its digest, origin and version; no private path or content is emitted.
An unknown key or depth limit in a known container emits a skipped-branch boundary
with its known container path; the private key and value are omitted.
Only matching-version native-history copies qualify required scenarios:
`message`, `tool-result`, `tool-error`, `image`, `compression`, `unfinished-call`,
`reopen`. Historical or unknown-version copies supply supplemental evidence only.

## Translation review and current acceptance gaps

`data/mapping.json` has an automatically generated row for every current root,
including nested variants and sentinel/legacy protobuf definitions. Every row
has two receivers. These are **unreviewed candidates**, not a completed loss map:
all decisions currently say `unknown`. The strict gate is intentionally red.
Optional `transfer.fields` with code evidence annotates fields for the first-page
review summary; it never supplies a preservation decision or a reviewed hash.
The summary separates code declarations from sample observations and collapses
the complete report. It counts manually linked rows and labels all other rows
“not analyzed”; it does not infer that they are unused by transfer. Strict consumer
reachability belongs to the follow-up PR. All source/dependency invalidations remain red.
For each row, review the native fields and reachable definitions against Bridge
storage, projection and export. Record the Bridge behavior, each receiver's
`lossless` / `lossy` / `unsupported` outcome, exact losses and code evidence; copy
the current source `basisHash` into the row's `reviewedHash` and each direction's
distinct `basisHash` into that receiver's `reviewedHash` after reviewing that
direction. Generate a fresh candidate against current clients and Bridge code
before making these decisions. The shipped-table test validates both open and
confirmed rows; only the separate strict acceptance gate requires every decision.
Do not mark all rows unsupported merely to make the check green.

The baseline corpus proves only message/tool-result/image for Claude and Codex.
Antigravity's available native sample comes from a candidate of unverified client
version, so it qualifies none. There is no matched 0.174 corpus. Neither pinned
snapshot is an accepted complete format contract. Partial Claude analysis and
opaque/custom Rust serialization also remain visible. The diff reports changed
sources, fields and dependent rows but cannot certify unchanged behavior.

Known Bridge behavior to verify per row: portable turns select user/assistant
messages, omit meta/sidechain context and thinking, may summarize for a token
budget, preserve a matched supported tool pair structurally, otherwise render it
as text; an unfinished call may be omitted, and tool-error flags need separate
review. Native protobuf persistence and CLI transcript input are distinct from
Bridge's projection. See `../../src/core/conversation/portable-turns.ts`,
`../../src/core/conversation/continuation.ts`, `../../src/core/pty/antigravity-step-entries.ts` and
`../../src/core/pty/antigravity-transcript.ts` for the actual implementation.

A follow-up PR must exercise the canonical conversation through the normal Bridge
in all six directions and reopen it with the receiving client. Compare saved,
delivered and restored data, reporting expected loss, new loss or unverified.
New-client reads-old and rollback remain separately unverified here. Authenticated
runs require the lead's stand window; no account volumes belong in this tool.

## Updating a pin

Capture both versions with identical scenario coverage, inspect the generated
source/field/dependency report, explicitly review every stale target decision,
and commit the new snapshot and readable diff in the same client-update PR.
Never turn an insufficient sample into a green empty diff. The current update
records source compatibility decisions separately from the still-red full
translation/scenario acceptance gate. Open mapping rows remain open.

Official Codex sources: https://github.com/openai/codex/releases/tag/rust-v0.173.0
and https://github.com/openai/codex/releases/tag/rust-v0.174.0 . Antigravity CLI
installation source: https://antigravity.google/cli/install.sh . Snapshot extraction
uses installed client bytes and exact release archives, not moving documentation.
