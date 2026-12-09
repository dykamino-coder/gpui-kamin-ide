# Hook capability map

`hook-capabilities.ts` is the execution authority for all three registration paths.
Native means a connected native callback; Bridge means an observed boundary and
an authenticated client command relay; unavailable declarations of one session
start are listed in ONE collapsed conversation entry (`hook_summary`: event,
source and reason per item; `hook-notices.ts`), whose UUID derives from the
conversation and the set, so switching back and forth never repeats it. An unavailable declaration
never rejects chat startup or engine switching. This is not a claim that the
underlying CLI lacks every unavailable event.

Evidence, checked against installed clients on 2026-12-05:

- **[C]** Claude Code 2.1.336 installed `@anthropic-ai/claude-code/bin/claude.exe`,
  embedded hook-event schema, and [official hook reference](https://code.claude.com/docs/en/hooks).
  Canonical event names below pass through unchanged.
- **[X]** Codex 0.174.0 installed `@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex`:
  `ExperimentalFeatureHookEventName` and configured hook matcher enum contain
  PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SessionStart,
  SessionEnd, SubagentStart and SubagentStop (also PreModelRequest and Interrupt,
  outside Bridge's HookEvent type). Bridge does not connect that native hook
  transport. MCP boundaries observe the three tool outcomes; session teardown
  observes SessionEnd. Other CLI callbacks must not be invented from UI state.
- **[A]** agy 1.5.24 installed `/usr/local/bin/agy`: embedded HookArgs getters and
  hook config reference declare PreToolUse, PostToolUse, PreInvocation,
  PostInvocation, Stop, SessionStart. `PreInvocation` has `lastUserInput`;
  HookArgs exposes conversationId, rootConversationId and cwd; toolCall exposes
  id/name/args; output schema contains decision/reason, updatedInput, injectSteps,
  overwriteResult and terminationBehavior. PostInvocation has no canonical
  HookEvent equivalent and is not silently equated with Stop. SessionEnd is not
  a hook callback (its other binary occurrence is authentication analytics).
  Stop carries terminationReason: ERROR (with `error`) is the failed turn,
  USER_CANCELED the interrupted one.
- **[B]** Bridge implementation: `antigravity-hooks.ts` (native wire adaptation),
  `codex-tool-hooks.ts` (MCP boundaries), `bridge-lifecycle.ts` (Codex thread start
  and `turn/completed`: SessionStart with source startup/resume, Stop with
  stop_hook_active=false; a Stop decision cannot continue the turn and is not
  applied), `turn-end.ts` (one turn-end mapping for every engine, as Claude Code
  does it: a finished turn runs Stop, an API error runs StopFailure instead with
  `error` = Claude's error type from the engine's text, matched by the matcher,
  and error_details/last_assistant_message = that text; an interrupted turn runs
  neither; StopFailure output is ignored), `proxy-rewriter.ts` (Claude native relay),
  `session-end.ts` and `../pty/session-core.ts` (real session teardown),
  `bridge-emitter.ts` (the five Bridge events with connected producers), and
  `bridge-lifecycle.ts` for events an engine has no callback for but Bridge has
  a fact of: PreCompact/PostCompact (matcher = trigger) when Bridge asks for
  `/compact` (ChatGPT `thread/compact/start`; agy: the command delivered to its
  terminal, `terminal-command-receipts.ts`) and when the engine reports it
  (ChatGPT `contextCompaction` item start and end; agy's compaction step, manual
  when it answers the chat's `/compact`; agy compacting on its own has no fact
  before it, so its PreCompact `auto` does not run); SubagentStart/SubagentStop
  (matcher = agent type) from agy's own tool hooks for `invoke_subagent`
  (`antigravity-subagent-hooks.ts`, one per subagent; a denied call starts none);
  Notification (matcher = notification_type) when Bridge shows a question card
  (`elicitation_dialog`) or a plan for approval (`permission_prompt`);
  UserPromptSubmit for ChatGPT before Bridge hands the prompt to codex: exit 2,
  `decision: "block"` or `continue: false` keep it from the model (the chat
  shows why), `additionalContext` or the plain stdout goes to the model with it.
  Decisions of the other observed events are not applied. ChatGPT subagents run
  in their own codex threads; until a session owns those threads Bridge has no
  fact of their start and end. Bridge does not infer idle_prompt or model
  lifecycle from terminal text.

| Canonical HookEvent    | Claude                           | ChatGPT / Codex                                                                        | Antigravity                                                  |
| ---------------------- | -------------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| PreToolUse             | Native `PreToolUse` [C]          | Bridge [B]                                                                             | Native `PreToolUse` [A,B]                                    |
| PostToolUse            | Native `PostToolUse` [C]         | Bridge [B]                                                                             | Native `PostToolUse` [A,B]                                   |
| PostToolUseFailure     | Native `PostToolUseFailure` [C]  | Bridge [B]                                                                             | Native `PostToolUse (error result)` [A,B]                    |
| PostToolBatch          | Native `PostToolBatch` [C]       | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| Notification           | Native `Notification` [C]        | Bridge (question card, plan approval) [B]                                              | Bridge (question card, plan approval) [B]                    |
| UserPromptSubmit       | Native `UserPromptSubmit` [C]    | Bridge (before the prompt goes to codex; block and context applied) [B]                | Native `PreInvocation` [A,B]                                 |
| UserPromptExpansion    | Native `UserPromptExpansion` [C] | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| SessionStart           | Native `SessionStart` [C]        | Bridge (thread started/resumed) [B]                                                    | Native `SessionStart` [A,B]                                  |
| SessionEnd             | Native `SessionEnd` [C]          | Bridge [B]                                                                             | Bridge [B]                                                   |
| Stop                   | Native `Stop` [C]                | Bridge (`turn/completed`; decision not applied) [B]                                    | Native `Stop` [A,B]                                          |
| StopFailure            | Native `StopFailure` [C]         | Bridge (`turn/completed` failed) [B]                                                   | Native `Stop` (ERROR) [A,B]                                  |
| SubagentStart          | Native `SubagentStart` [C]       | Unavailable (CLI `SubagentStart`; subagent threads not yet owned by the session) [X,B] | Bridge (`invoke_subagent` allowed in agy's PreToolUse) [A,B] |
| SubagentStop           | Native `SubagentStop` [C]        | Unavailable (CLI `SubagentStop`; subagent threads not yet owned by the session) [X,B]  | Bridge (`invoke_subagent` in agy's PostToolUse) [A,B]        |
| PreCompact             | Native `PreCompact` [C]          | Bridge (`/compact`; codex's compaction item started) [B]                               | Bridge (`/compact` delivered; manual only) [B]               |
| PostCompact            | Native `PostCompact` [C]         | Bridge (codex's compaction item completed) [B]                                         | Bridge (agy's compaction step) [B]                           |
| PermissionRequest      | Native `PermissionRequest` [C]   | Unavailable (CLI `PermissionRequest`; transport unconnected) [X,B]                     | Unavailable [A,B]                                            |
| PermissionDenied       | Native `PermissionDenied` [C]    | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| MessageDisplay         | Native `MessageDisplay` [C]      | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| Elicitation            | Native `Elicitation` [C]         | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| ElicitationResult      | Native `ElicitationResult` [C]   | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| TaskCreated            | Native `TaskCreated` [C]         | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| TaskCompleted          | Native `TaskCompleted` [C]       | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| TeammateIdle           | Native `TeammateIdle` [C]        | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| Setup                  | Native `Setup` [C]               | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| DirectoryAdded         | Native `DirectoryAdded` [C]      | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| InstructionsLoaded     | Native `InstructionsLoaded` [C]  | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| ConfigChange           | Native `ConfigChange` [C]        | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| CwdChanged             | Native `CwdChanged` [C]          | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| FileChanged            | Native `FileChanged` [C]         | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| WorktreeCreate         | Native `WorktreeCreate` [C]      | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| WorktreeRemove         | Native `WorktreeRemove` [C]      | Unavailable [X,B]                                                                      | Unavailable [A,B]                                            |
| BridgeReconnect        | Bridge [B]                       | Bridge [B]                                                                             | Bridge [B]                                                   |
| MicAudioDetected       | Unavailable (no producer) [B]    | Unavailable (no producer) [B]                                                          | Unavailable (no producer) [B]                                |
| ConnectorStatusChanged | Bridge [B]                       | Bridge [B]                                                                             | Bridge [B]                                                   |
| AutoUpdateAvailable    | Unavailable (no producer) [B]    | Unavailable (no producer) [B]                                                          | Unavailable (no producer) [B]                                |
| PluginInstalled        | Bridge [B]                       | Bridge [B]                                                                             | Bridge [B]                                                   |
| PluginUninstalled      | Bridge [B]                       | Bridge [B]                                                                             | Bridge [B]                                                   |
| MarketplaceUpdated     | Bridge [B]                       | Bridge [B]                                                                             | Bridge [B]                                                   |

## Declaration compatibility and payloads

The same selector handles event availability, handler type, async/asyncRewake,
host, provenance and conditions. Native Claude declarations retain CLI semantics.
Client relay paths accept reviewed user/plugin synchronous command declarations
on local/auto; unsupported handlers, remote hosts, project commands and conditions
requiring unavailable fields are skipped with a notice. Invalid regex matchers
also produce a notice. Unsupported protective PreToolUse declarations retain a
server-side guard: matched tools are denied with the declaration reason until
the hook is repaired, while chat startup and healthy neighboring hooks continue.
Malformed hook declarations are isolated with their source and reason.
Unauthenticated publications and atomic publication failures remain security or
infrastructure errors; they are not capability rejections.

The map records the connected payload contract: Claude native JSON and command
stdout/stderr/exit status pass through; Codex MCP names/arguments/results become
tool_name/tool_input/tool_response; Antigravity conversationId and toolCall fields
become session_id and tool_use_id/tool_name/tool_input, and lastUserInput becomes
prompt. SessionEnd supplied by Bridge carries hook_event_name, session_id, cwd,
reason. Bridge relay commands have a bounded receipt at teardown; timeout/failure
is reported, never retried as a second command. Notice entries are session-local,
replayable on reconnect, and are not inserted into model history.

Part two, explicitly not implemented here: event-by-event bidirectional field
mapping for the 31 CLI HookEvents (all optional metadata, nested subagent/task,
permission, compaction, notification and model fields), native Codex hook transport
integration, and cross-engine transformation of native handler outputs beyond the
existing tool decision adapters. No unsupported callback or output is fabricated
in this first part. See the input/output descriptors in the executable map for
what is connected today.
