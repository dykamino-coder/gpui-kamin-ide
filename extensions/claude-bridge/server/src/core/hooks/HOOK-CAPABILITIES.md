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
  (`antigravity-subagent-hooks.ts`, one per subagent; a denied call starts none)
  and from the turns of the ChatGPT subagent threads the session owns
  (`codex-subagent-hooks.ts`, matcher = the thread's role, `default` without one;
  a turn is the subagent's work on what it was given, SubagentStop carries its
  last message);
  Notification (matcher = notification_type) when Bridge shows a question card
  (`elicitation_dialog`) or a plan for approval (`permission_prompt`);
  UserPromptSubmit for ChatGPT before Bridge hands the prompt to codex: exit 2,
  `decision: "block"` or `continue: false` keep it from the model (the chat
  shows why), `additionalContext` or the plain stdout goes to the model with it.
  PermissionRequest runs before a workspace permission card or ExitPlanMode approval.
  Codex and Antigravity apply `if` to the original tool and arguments before
  consuming a one-time handler. Tool names can use the native name, the user-tools
  alias or the active engine's MCP name. Unrelated tools skip the extra round trip.
  The client sends only a request ID for calls marked with `permissionHook`.
  The server resolves the original tool and input, then runs matching synchronous
  commands on the authenticated client with a shared ten-second budget.
  A denial, failure, timeout or requested rewrite blocks execution. A successful
  check still requires the usual human confirmation. Automatically allowed or
  denied workspace calls skip this event. The workspace path requires both a
  client and server with this protocol. Claude keeps its native permission hook.
  For synced Claude commands such as `Bash(git *)`, the CLI matches the tool
  name and the Bridge dispatcher checks its arguments before running the command.
  TaskCreated and TaskCompleted compare the confirmed local list after TodoWrite approval.
  TaskCreated requires taskCreationProtocol 1. An explicit ID absent from the previous
  list (including the first write) signals creation, even if already completed.
  A rename or reorder preserves identity. Creation ignores continue=false alone.
  The client sends only transitioned IDs. The server validates them against
  the pending replacement and supplies the subjects. Both peers need this
  protocol. No second TodoList request or permission card is issued.
  TaskCompleted requires the same explicit taskId on both versions and a transition
  from pending or in_progress to completed. Exit 2, a block decision, failure or
  timeout stops the whole replacement. No inference from task text, positions,
  transcript replay, background processes or engine-native plans. Clients that
  discard IDs cannot supply this event. Claude keeps native task handling.
  PermissionDenied requires an auto-mode classifier denial. Rejecting a user
  prompt or blocking PreToolUse is not such a verdict.
  TeammateIdle is informational. Codex 0.177.3 app-server schema
  ThreadStatusChangedNotification distinguishes active and idle. Bridge observes
  that transition on an owned child thread. Antigravity reports a child Stop
  with fullyIdle after a creation receipt. Errors, cancelled jobs and legacy
  batch completions do not produce that Antigravity event. team_name is the
  parent conversation ID and teammate_name is the child nickname or child ID.
  A command cannot resume the child or veto its idle state.
  Decisions of the other observed events are not applied. Bridge does not infer
  idle_prompt or model lifecycle from terminal text.

| Canonical HookEvent    | Claude                           | ChatGPT / Codex                                                         | Antigravity                                                                      |
| ---------------------- | -------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| PreToolUse             | Native `PreToolUse` [C]          | Bridge [B]                                                              | Native `PreToolUse` [A,B]                                                        |
| PostToolUse            | Native `PostToolUse` [C]         | Bridge [B]                                                              | Native `PostToolUse` [A,B]                                                       |
| PostToolUseFailure     | Native `PostToolUseFailure` [C]  | Bridge [B]                                                              | Native `PostToolUse (error result)` [A,B]                                        |
| PostToolBatch          | Native `PostToolBatch` [C]       | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| Notification           | Native `Notification` [C]        | Bridge (question card, plan approval) [B]                               | Bridge (question card, plan approval) [B]                                        |
| UserPromptSubmit       | Native `UserPromptSubmit` [C]    | Bridge (before the prompt goes to codex; block and context applied) [B] | Native `PreInvocation` [A,B]                                                     |
| UserPromptExpansion    | Native `UserPromptExpansion` [C] | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| SessionStart           | Native `SessionStart` [C]        | Bridge (thread started/resumed) [B]                                     | Native `SessionStart` [A,B]                                                      |
| SessionEnd             | Native `SessionEnd` [C]          | Bridge [B]                                                              | Bridge [B]                                                                       |
| Stop                   | Native `Stop` [C]                | Bridge (`turn/completed`; decision not applied) [B]                     | Native `Stop` [A,B]                                                              |
| StopFailure            | Native `StopFailure` [C]         | Bridge (`turn/completed` failed) [B]                                    | Native `Stop` (ERROR) [A,B]                                                      |
| SubagentStart          | Native `SubagentStart` [C]       | Bridge (a subagent thread's turn started) [B]                           | Bridge (`invoke_subagent` allowed in agy's PreToolUse) [A,B]                     |
| SubagentStop           | Native `SubagentStop` [C]        | Bridge (its turn ended, or its thread ended mid-turn) [B]               | Bridge (child Stop for asynchronous calls, PostToolUse for blocking calls) [A,B] |
| PreCompact             | Native `PreCompact` [C]          | Bridge (`/compact`; codex's compaction item started) [B]                | Bridge (`/compact` delivered; manual only) [B]                                   |
| PostCompact            | Native `PostCompact` [C]         | Bridge (codex's compaction item completed) [B]                          | Bridge (agy's compaction step) [B]                                               |
| PermissionRequest      | Native `PermissionRequest` [C]   | Bridge workspace prompt and plan approval [X,B]                         | Bridge workspace prompt and plan approval [A,B]                                  |
| PermissionDenied       | Native `PermissionDenied` [C]    | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| MessageDisplay         | Native `MessageDisplay` [C]      | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| Elicitation            | Native `Elicitation` [C]         | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| ElicitationResult      | Native `ElicitationResult` [C]   | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| TaskCreated            | Native `TaskCreated` [C]         | Bridge TodoWrite with stable taskId [X,B]                               | Bridge TodoWrite with stable taskId [A,B]                                        |
| TaskCompleted          | Native `TaskCompleted` [C]       | Bridge TodoWrite with stable taskId [X,B]                               | Bridge TodoWrite with stable taskId [A,B]                                        |
| TeammateIdle           | Native `TeammateIdle` [C]        | Owned child thread active to idle [X,B]                                 | Owned child Stop with fullyIdle [A,B]                                            |
| Setup                  | Native `Setup` [C]               | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| DirectoryAdded         | Native `DirectoryAdded` [C]      | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| InstructionsLoaded     | Native `InstructionsLoaded` [C]  | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| ConfigChange           | Native `ConfigChange` [C]        | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| CwdChanged             | Native `CwdChanged` [C]          | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| FileChanged            | Native `FileChanged` [C]         | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| WorktreeCreate         | Native `WorktreeCreate` [C]      | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| WorktreeRemove         | Native `WorktreeRemove` [C]      | Unavailable [X,B]                                                       | Unavailable [A,B]                                                                |
| BridgeReconnect        | Bridge [B]                       | Bridge [B]                                                              | Bridge [B]                                                                       |
| MicAudioDetected       | Unavailable (no producer) [B]    | Unavailable (no producer) [B]                                           | Unavailable (no producer) [B]                                                    |
| ConnectorStatusChanged | Bridge [B]                       | Bridge [B]                                                              | Bridge [B]                                                                       |
| AutoUpdateAvailable    | Unavailable (no producer) [B]    | Unavailable (no producer) [B]                                           | Unavailable (no producer) [B]                                                    |
| PluginInstalled        | Bridge [B]                       | Bridge [B]                                                              | Bridge [B]                                                                       |
| PluginUninstalled      | Bridge [B]                       | Bridge [B]                                                              | Bridge [B]                                                                       |
| MarketplaceUpdated     | Bridge [B]                       | Bridge [B]                                                              | Bridge [B]                                                                       |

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
