# Managed CLI format review

## 2026-12-22

The Linux x64 candidates contain 117 Claude, 1,171 Codex and 1,178 Antigravity
definitions including historical evidence. A field inventory alone cannot
establish that another engine can replay a turn.

- Claude Code [2.1.354](https://github.com/anthropics/claude-code/releases/tag/v2.1.354)
  wrote 30 records across an Opus 5.6 turn and a Sonnet 5.6 continuation
  against a local test provider. The reader accepted the journal including
  the non-rendering `api-request-route` record. The embedded registry used by
  the static extractor was unavailable. Keep the 2.1.336 declarations and
  observations attributed to that binary until independently confirmed.
- Codex [0.179.0](https://github.com/openai/codex/releases/tag/rust-v0.179.0)
  adds an internal `executor_environment_id` to command execution. Serde skips
  that field, so a journal reader cannot rely on it. The protocol distinguishes
  `GatewaySpendLimitExceeded` from `StrongSessionRequired`. Keep these
  reasons distinct when diagnosing failures. The matching Rust archive and
  app-server schema supplied the new declarations.
- Antigravity [1.6.1](https://antigravity.google/docs/changelog/) retains the
  transcript summary fields. The binary adds `source_steps` and annotates the
  existing `agent_tool_call` and `agent_tool_result` fields. Check for them in
  authenticated subagent journals before using them to link child turns.
  Bridge passes `--no-server` to keep each interactive session isolated
  from the new shared CLI server.

## 2026-12-13

The new inputs are the 0.177.3 Codex Rust release archive, the matching
app-server schema, and the Linux x64 Antigravity 1.5.30 binary from Google's
installer manifest. Both clients were inspected offline. The earlier Claude
2.1.336 evidence and sample provenance are unchanged. The combined inventory
covers 116 Claude definitions, 1,171 Codex definitions and 1,171 Antigravity
definitions. All transfer decisions remain open.

- Codex changed image generation input paths and added audio transcript and
  compaction metadata. Preserve absent image paths. No automatic replay of
  execution grants or credentials across engines.
- Antigravity kept all 119 step discriminators and the same transcript summary
  fields. The protobuf declarations gained elicitation call IDs and resolution
  outcomes. Their presence in a declaration alone cannot establish that a
  journal contains the original question or that it can be answered again.
- Claude 2.1.346 produced an additional api-request-route record in a local
  ToolSearch session. The prior embedded JS registry was unavailable. Keep
  the 2.1.336 static evidence until the new reader and writer can be verified.

## Previous comparison

Clients: Codex **0.173.0 → 0.174.0**, Antigravity **1.5.23 → 1.5.24**;
Claude **2.1.336**, unchanged (npm latest checked 2026-12-04).
The candidate snapshot is not a published server image tag.

Two captures and comparison took **65.220 seconds**, excluding downloads and
container startup. The diagnostic comparison remains **INSUFFICIENT**: matching
new-version native samples and authenticated replay are unavailable. Structural
compatibility below is a source review, not proof of successful live delivery.

| Engine      | Added roots | Removed roots | Added fields | Removed fields | Changed fields | Other changes |
| ----------- | ----------: | ------------: | -----------: | -------------: | -------------: | ------------: |
| Claude      |           0 |             0 |            0 |              0 |              0 |             0 |
| Codex       |           5 |             0 |           16 |              2 |              3 |           365 |
| Antigravity |           0 |             0 |            7 |              0 |              2 |            24 |

The 425 total changes include source fingerprints and sample provenance. Codex's
233 observed-field and six observed-root removals mean no matching 0.174 corpus;
they are **not** established format removals. Antigravity descriptor source IDs
change with their hashes (three added / three removed); this is not type removal.

## Decisions for history readers and conversation transfer

| Changed source or fields                                                                    | Bridge path / decision                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex `RolloutItem::EventMsg`, `RolloutEventPayload`, event metadata and rejected audio IDs | Compatible wire representation by `history/rollout_payload.rs`: empty metadata serializes the original event; rejected IDs remain in `turn_complete.error`. Codex owns rollout resume; Bridge reads normalized app-server items. Internal Rust shape changes require no Bridge rollout parser change. Authenticated resume remains unverified. |
| Codex `ImageGenerationEndEvent.image_metadata`                                              | Not preserved: image-generation items already use Bridge's visible unsupported-item path. The new metadata is not added to portable turns. This is an explicit limitation, not a lossless claim.                                                                                                                                               |
| Codex moderation results, MCP startup duration, token usage model                           | Compatible with existing text/tool/usage projection in `core/codex/normalize.ts`; the added auxiliary fields are not persisted by that projection. No new moderation, startup-status or accounting feature is enabled.                                                                                                                         |
| Codex multi-agent V3 and spawn service-tier settings                                        | No new multi-agent/settings behavior enabled. Unsupported conversation items retain the existing visible marker; service-tier settings are not part of portable conversation turns.                                                                                                                                                            |
| Antigravity planner/chat `raw_thinking`                                                     | Same field numbers, string type, cardinality and JSON name; descriptors add explicit proto3 optional presence. Bridge reads CLI transcript `thinking`, not this native protobuf field. No conversion change justified by descriptors alone; new-version CLI projection needs live confirmation.                                                |
| Antigravity customization scope/status, media-search option, toolbar flag                   | Auxiliary native configuration additions; no matching reader in the conversation/CLI-transcript projection. Existing text, tools, images and context conversion unchanged by source review.                                                                                                                                                    |
| Antigravity `CortexStepType`                                                                | Both binaries contain the same 119 values. Bridge's older 117-value map omitted `CONFIG` (141) and `UNSPECIFIED` (0). Add CONFIG context metadata and retain UNSPECIFIED as a visible unsupported-step entry. A test compares all 119 names against the client snapshot.                                                                       |

Codex new roots are `RolloutEventMetadata`, `RolloutEventPayload`,
`PromptWellbeingResult`, `MultiAgentVersion::V3`, and `SpawnServiceTierOverride`.
The two removed fields are the former EventMsg tuple payload and
`ErrorEvent.rejected_audio_file_ids`; the serializer preserves the latter's wire
location. New fields are detailed in the generated report linked below.

The extractor now treats `serde_json::Value` as an opaque external JSON type.
Previously it could resolve to an unrelated local `Value` definition and report
false dependencies. Both snapshots were regenerated with the corrected analyzer;
qualified names and imports/aliases have regression coverage.

Inventory (roots / fields, including enum values): Claude **116 / 368** both;
Codex **1054 / 2399 → 1053 / 2180**; Antigravity **1158 / 6790 → 1158 / 6797**.
The candidate mapping covers **2327** roots and leaves decisions explicitly open.
The comparison invalidates **2327** current mapping rows because fingerprints include
both endpoints and Bridge production code. Five rows have partial manual links;
the remaining rows are **not analyzed**, not declared unused.

No complete translation-table audit or six-direction canonical conversation is
claimed. Samples cover only message, tool result and image at baseline; the
Antigravity sample version is unknown. Required scenarios, new-version samples,
replay and rollback stay unverified and keep the strict diagnostic gate red.

[Full generated source, field and dependent-row report](managed-cli-diff.md)
contains the collapsed detailed inventory and diagnostic failures.
