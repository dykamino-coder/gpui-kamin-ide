# Hook capability map

The capability table in `../../shared/hook-events.ts` (`HOOK_TABLE`, one column
file per engine: `hook-cells-*.ts`) is the single source: for every event and
engine it records the mode, the event's source, the fields a hook receives,
whether its output changes the outcome, how the cell was checked and what
differs from Claude Code. `hook-capabilities.ts` reads it and is the execution
authority for all three registration paths; the hook editor shows the same
cells; the summary table and the details below are checked against it
(`../../shared/hook-table.test.ts`). "Pending live" means the pass on the
acceptance stand has not been recorded yet.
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
  and `turn/completed`: SessionStart with source startup/resume/clear/compact and context for the next turn, Stop with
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
  `decision: "block"` or `continue: false` keep it from the model,
  `additionalContext` or the plain stdout goes to the model with it.
  A refused prompt goes back to its sender on every engine that does not keep
  it, with the hook's reason and its attachments. Claude's CLI says so in its
  transcript (`promptSubmitEnding`: `promptKept` decides, `ending.kind` says
  why; `packages/submission-contract/prompt-ending.ts`). A prompt that stays
  (Claude's `continue: false`, every block in Antigravity) is not returned: the
  chat shows the reason, and the model reads the prompt with the next one.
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
  Elicitation and ElicitationResult (matcher = MCP server name) run in
  `elicitation-hooks.ts` on the one path every such engine's MCP question takes
  (`../pty/mcp-elicitation.ts`): the Elicitation hooks, then the chat's card,
  then the ElicitationResult hooks on the person's answer. As in Claude Code, an
  Elicitation hook that exits 0 with `hookSpecificOutput.action` (accept with
  `content`, decline or cancel) answers the request: no card opens and no
  ElicitationResult hook runs for that answer; exit 2 or a top-level
  `decision: "block"` declines it. An ElicitationResult hook also runs when the
  person declines or cancels; its `action` replaces theirs and its `content`
  replaces the whole submitted object; exit 2 or a block declines without the
  values. Any other exit leaves the request as it is. Hooks run in declaration
  order and the first decision stands. A request the engine withdrew (codex
  `serverRequest/resolved`, a closed thread, a closed gateway connection) is
  cancelled: the card is withdrawn, the hook in flight is not started again and
  no ElicitationResult hook runs for it. ChatGPT's source is the app-server's
  `mcpServer/elicitation/request` (an MCP server or app codex runs; a repeated
  request id still open is the same question). The MCP servers behind the
  gateway (the `user-tools` servers of every engine, Claude included) run in
  the Bridge client; agy is an MCP client of the gateway and never sees their
  `elicitation/create`, nor does any engine's CLI. The client's MCP host
  (`extension/src/main/mcp/server-elicitation.ts`) relays such a question to
  the server (`../pty/client-elicitation.ts`, wire contract
  `packages/elicitation-contract`) when the chat that asks is known: the server
  asks on the stream of that chat's own call (Streamable HTTP, a stateless
  input round), or one chat alone has a call to that server in flight that does
  not wait for an answer already. One server process serves every chat of the
  client and a stdio request names no tool call, so with none or several such
  chats it is not guessed and is asked in the client's own form, without
  hooks, as it is when the server or the client predates the relay (the server
  advertises `clientElicitation: 1` in `session:created`). A relayed question
  runs this path for every engine; for Claude, whose CLI never sees it, Bridge
  runs the command and http declarations itself. The client cancelling (the MCP
  server's `notifications/cancelled`, the tool call stopped, the turn stopped),
  the tab closing or the session's end answers it `cancel` once and withdraws
  the card. As an approval card, it survives a reconnect of the same session
  (the server advertises `clientElicitationReconnect`); an older client's question
  is cancelled with its socket. This is the only source for Antigravity; the gateway's own
  `elicitation/create` route uses the same path, but nothing sends to it, and a
  server agy runs itself is not reported by any of agy's hook callbacks.
  MessageDisplay (no matcher) runs in `message-display.ts` when a record of the
  chat's journal with assistant text has left for the page in the live tail
  (`../pty/session-jsonl-wiring.ts`), once per record id. History, a restored
  chat, a reconnected page and a re-read rewritten journal are replay and run
  nothing. The call has the form Claude Code uses without a terminal: one call
  per complete message (`index` 0, `final` true, `delta` = the whole text);
  `message_id` is the journal record, `turn_id` the journal record of the prompt
  that opened the turn when this server run delivered it. The first successful
  displayContent in declaration order replaces live text in the connected view.
  The original can be visible until the hook finishes. Replay keeps the original.
  Subagent messages are not reported.
  UserPromptExpansion (matcher = command name) runs when Bridge itself expands a
  typed user command for an engine without native user commands
  (`../pty/user-components.ts`). Bridge waits for matching hooks before delivery.
  A block returns the original draft. Additional context travels only in the
  hidden model input. Bridge prompt commands, MCP prompts and native commands
  are excluded.
  Decisions of the other observed events are not applied. Bridge does not infer
  idle_prompt or model lifecycle from terminal text.

| Canonical HookEvent    | Claude                                                            | ChatGPT / Codex                                                                                | Antigravity                                                                      |
| ---------------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| PreToolUse             | Native `PreToolUse` [C]                                           | Bridge [B]                                                                                     | Native `PreToolUse` [A,B]                                                        |
| PostToolUse            | Native `PostToolUse` [C]                                          | Bridge [B]                                                                                     | Native `PostToolUse` [A,B]                                                       |
| PostToolUseFailure     | Native `PostToolUseFailure` [C]                                   | Bridge [B]                                                                                     | Native `PostToolUse (error result)` [A,B]                                        |
| PostToolBatch          | Native `PostToolBatch` [C]                                        | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| Notification           | Native `Notification` [C]                                         | Bridge (question card, plan approval) [B]                                                      | Bridge (question card, plan approval) [B]                                        |
| UserPromptSubmit       | Native `UserPromptSubmit` [C]                                     | Bridge (before the prompt goes to codex; block and context applied) [B]                        | Native `PreInvocation` [A,B]                                                     |
| UserPromptExpansion    | Native `UserPromptExpansion` [C]                                  | Bridge (typed user command, block and additionalContext) [B]                                   | Bridge (typed user command, block and additionalContext) [B]                     |
| SessionStart           | Native `SessionStart` [C]                                         | Bridge (next turn context) [B]                                                                 | Native `SessionStart` [A,B]                                                      |
| SessionEnd             | Native `SessionEnd` [C]                                           | Bridge [B]                                                                                     | Bridge [B]                                                                       |
| Stop                   | Native `Stop` [C]                                                 | Bridge (`turn/completed`; decision not applied) [B]                                            | Native `Stop` [A,B]                                                              |
| StopFailure            | Native `StopFailure` [C]                                          | Bridge (`turn/completed` failed) [B]                                                           | Native `Stop` (ERROR) [A,B]                                                      |
| SubagentStart          | Native `SubagentStart` [C]                                        | Bridge (a subagent thread's turn started) [B]                                                  | Bridge (`invoke_subagent` allowed in agy's PreToolUse) [A,B]                     |
| SubagentStop           | Native `SubagentStop` [C]                                         | Bridge (its turn ended, or its thread ended mid-turn) [B]                                      | Bridge (child Stop for asynchronous calls, PostToolUse for blocking calls) [A,B] |
| PreCompact             | Native `PreCompact` [C]                                           | Bridge (`/compact`; codex's compaction item started) [B]                                       | Bridge (`/compact` delivered; manual only) [B]                                   |
| PostCompact            | Native `PostCompact` [C]                                          | Bridge (codex's compaction item completed) [B]                                                 | Bridge (agy's compaction step) [B]                                               |
| PermissionRequest      | Native `PermissionRequest` [C]                                    | Bridge workspace prompt and plan approval [X,B]                                                | Bridge workspace prompt and plan approval [A,B]                                  |
| PermissionDenied       | Native `PermissionDenied` [C]                                     | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| MessageDisplay         | Native `MessageDisplay` [C]                                       | Bridge (live message text only, original retained for replay) [B]                              | Bridge (live message text only, original retained for replay) [B]                |
| Elicitation            | Native `Elicitation` [C]; Bridge for the client's relay [B]       | Bridge (`mcpServer/elicitation/request` and the client's relay; answers before the card) [X,B] | Bridge (the client's relay of a gateway MCP server's question) [A,B]             |
| ElicitationResult      | Native `ElicitationResult` [C]; Bridge for the client's relay [B] | Bridge (the card's answer; may replace or decline it) [B]                                      | Bridge (the card's answer; may replace or decline it) [A,B]                      |
| TaskCreated            | Native `TaskCreated` [C]                                          | Bridge TodoWrite with stable taskId [X,B]                                                      | Bridge TodoWrite with stable taskId [A,B]                                        |
| TaskCompleted          | Native `TaskCompleted` [C]                                        | Bridge TodoWrite with stable taskId [X,B]                                                      | Bridge TodoWrite with stable taskId [A,B]                                        |
| TeammateIdle           | Native `TeammateIdle` [C]                                         | Bridge (owned child thread active to idle) [X,B]                                               | Bridge (owned child Stop with fullyIdle) [A,B]                                   |
| Setup                  | Native `Setup` [C]                                                | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| DirectoryAdded         | Native `DirectoryAdded` [C]                                       | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| InstructionsLoaded     | Native `InstructionsLoaded` [C]                                   | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| ConfigChange           | Native `ConfigChange` [C]                                         | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| CwdChanged             | Native `CwdChanged` [C]                                           | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| FileChanged            | Native `FileChanged` [C]                                          | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| WorktreeCreate         | Native `WorktreeCreate` [C]                                       | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| WorktreeRemove         | Native `WorktreeRemove` [C]                                       | Unavailable [X,B]                                                                              | Unavailable [A,B]                                                                |
| BridgeReconnect        | Bridge [B]                                                        | Bridge [B]                                                                                     | Bridge [B]                                                                       |
| MicAudioDetected       | Unavailable (no producer) [B]                                     | Unavailable (no producer) [B]                                                                  | Unavailable (no producer) [B]                                                    |
| ConnectorStatusChanged | Bridge [B]                                                        | Bridge [B]                                                                                     | Bridge [B]                                                                       |
| AutoUpdateAvailable    | Unavailable (no producer) [B]                                     | Unavailable (no producer) [B]                                                                  | Unavailable (no producer) [B]                                                    |
| PluginInstalled        | Bridge [B]                                                        | Bridge [B]                                                                                     | Bridge [B]                                                                       |
| PluginUninstalled      | Bridge [B]                                                        | Bridge [B]                                                                                     | Bridge [B]                                                                       |
| MarketplaceUpdated     | Bridge [B]                                                        | Bridge [B]                                                                                     | Bridge [B]                                                                       |

## Declaration compatibility and payloads

The same selector handles event availability, handler type, async/asyncRewake,
host, provenance and conditions. Native Claude declarations retain CLI semantics.
Client relay paths accept reviewed user/plugin command declarations on local/auto, and project commands the person allowed (the client publishes them
apart from the project's settings, `allowed-hooks.json`). A client `prompt` hook
goes to Claude Code as declared, on the events Claude runs one on
(`PROMPT_HOOK_EVENTS`): its own model answers and nothing runs on the client.
`agent` hooks do not: their tools would read the container, not the person's
machine. ChatGPT and Antigravity have no such hooks. Unsupported handlers,
remote hosts, project commands of an older client and conditions
requiring unavailable fields are skipped with a notice. Invalid regex matchers
also produce a notice. Unsupported protective PreToolUse declarations retain a
server-side guard: matched tools are denied with the declaration reason until
the hook is repaired, while chat startup and healthy neighboring hooks continue.
Malformed hook declarations are isolated with their source and reason.
Unauthenticated publications and atomic publication failures remain security or
infrastructure errors; they are not capability rejections.

### Background hooks

`async` and `asyncRewake` commands of the events Bridge runs start on the client
and nothing waits for them (`background-hooks.ts`, one path for every engine). Their
answer cannot allow, deny or change anything. Read in Claude Code 2.1.177 and kept:

- `async`: `systemMessage` and `additionalContext` reach the model with the next message;
- `asyncRewake`: exit code 2 starts a turn with stderr, or stdout when it is empty, in the
  CLI's own words; the Stop hooks of that turn get `stop_hook_active: true`. Any other
  code is silent;
- the declared timeout holds, ten minutes without one. A failure is only in the hook log.

A SessionEnd hook is started and left; the engine switch or the close goes on. When the
client is away at that moment, Bridge waits for it as for any other SessionEnd hook. A
client that leaves ends the wait: the command goes on there, and its answer is dropped.
A background PreToolUse declaration that cannot run gets its notice and no guard. The
client does not run these hooks with the call (`call-offer.ts`).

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

## Every event and engine

Generated from the capability table; `hook-table.test.ts` fails when it differs.

<!-- hook-table:start -->

### PreToolUse

- **Claude** — native. Source: Claude Code CLI. Fields: tool_name, tool_input, tool_use_id. Decides: blocks the tool call; permission decision: ask waits for the chat permission card in every mode, with the hook's reason. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: a tool call at the Bridge MCP gateway. Fields: tool_name, tool_input, tool_use_id (from the MCP call). Decides: allow, block or error; PreToolUse updatedInput runs the call with the new arguments, PostToolUse updatedToolOutput/updatedMCPToolOutput replaces the result, additionalContext is added to it; ask waits for the chat permission card. Checked: unit; live not recorded in this table.
- **Antigravity** — native. Source: agy PreToolUse. Fields: toolCall id, name and args as tool_use_id, tool_name and tool_input. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table. Limit: ask waits for the chat permission card for at most 590 seconds, then the call is refused.

### PostToolUse

- **Claude** — native. Source: Claude Code CLI. Fields: tool_name, tool_input, tool_use_id, tool_response. Decides: cannot block (the tool ran); block is feedback to the model. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: a tool call at the Bridge MCP gateway returned. Fields: tool_name, tool_input, tool_use_id (from the MCP call), tool_response. Decides: allow, block or error; PreToolUse updatedInput runs the call with the new arguments, PostToolUse updatedToolOutput/updatedMCPToolOutput replaces the result, additionalContext is added to it; ask waits for the chat permission card. Checked: unit; live not recorded in this table.
- **Antigravity** — native. Source: agy PostToolUse. Fields: toolCall id, name and args as tool_use_id, tool_name and tool_input, tool_response. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### PostToolUseFailure

- **Claude** — native. Source: Claude Code CLI. Fields: tool_name, tool_input, tool_use_id. Decides: cannot block (the tool failed); feedback to the model. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: a tool call at the Bridge MCP gateway failed. Fields: tool_name, tool_input, tool_use_id (from the MCP call). Decides: allow, block or error; PreToolUse updatedInput runs the call with the new arguments, PostToolUse updatedToolOutput/updatedMCPToolOutput replaces the result, additionalContext is added to it; ask waits for the chat permission card. Checked: unit; live not recorded in this table.
- **Antigravity** — native. Source: agy PostToolUse with an error result. Fields: toolCall id, name and args as tool_use_id, tool_name and tool_input. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### PostToolBatch

- **Claude** — native. Source: Claude Code CLI. Fields: tool_calls[]. Decides: additionalContext; block stops the loop before the next model call. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: the app-server reports each tool item, not where the model's batch ends or when the next model request starts; a pause between items is not a boundary.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: agy's hook schema has PreToolUse, PostToolUse, PreInvocation, PostInvocation, Stop and SessionStart: none marks the end of a batch of tool calls, and a pause between calls is not a boundary.

### Notification

- **Claude** — native. Source: Claude Code CLI. Fields: message, title, notification_type. Decides: no. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: Bridge opens a question card or a plan approval. Fields: message, notification_type (elicitation_dialog or permission_prompt). Decides: no. Checked: unit; live not recorded in this table. Limit: only the two waits Bridge shows itself; other notification types are not inferred.
- **Antigravity** — bridge. Source: Bridge opens a question card or a plan approval. Fields: message, notification_type (elicitation_dialog or permission_prompt). Decides: no. Checked: unit; live not recorded in this table. Limit: only the two waits Bridge shows itself; other notification types are not inferred.

### UserPromptSubmit

- **Claude** — native. Source: Claude Code CLI. Fields: prompt. Decides: blocks the prompt; additionalContext. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: Bridge, before it hands the prompt to codex. Fields: prompt. Decides: blocks the prompt; additionalContext. Checked: unit; live not recorded in this table.
- **Antigravity** — native. Source: agy PreInvocation. Fields: lastUserInput as prompt. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### UserPromptExpansion

- **Claude** — native. Source: Claude Code CLI. Fields: expansion_type, command_name, command_args, command_source, prompt. Decides: blocks the expansion; additionalContext. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: Bridge's own expansion of a typed user command. Fields: expansion_type (slash_command), command_name, command_args, command_source, prompt. Decides: blocks the expansion; additionalContext. Checked: unit; pending live. Limit: applies to typed user commands only, excluding Bridge prompt commands, MCP prompts and engine commands.
- **Antigravity** — bridge. Source: Bridge's own expansion of a typed user command. Fields: expansion_type (slash_command), command_name, command_args, command_source, prompt. Decides: blocks the expansion; additionalContext. Checked: unit; pending live. Limit: applies to typed user commands only, excluding Bridge prompt commands, MCP prompts and engine commands.

### SessionStart

- **Claude** — native. Source: Claude Code CLI. Fields: source. Decides: cannot block; adds context. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: thread start, resume, clear or completed compaction. Fields: source (startup, resume, clear or compact). Decides: cannot block. Successful foreground hooks add additionalContext or plain stdout once to the next accepted turn in declaration order. Checked: unit and simulated app-server. Limit: the first turn waits up to 5 s from SessionStart. Hooks keep their own timeouts. Late rules accompany the next turn.
- **Antigravity** — native. Source: agy SessionStart or the next PreInvocation after an observed reset (additionalContext via injectSteps). Fields: conversationId as session_id, cwd, source (startup, resume, clear or compact). Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### SessionEnd

- **Claude** — native. Source: Claude Code CLI. Fields: reason. Decides: no. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: Bridge's session teardown. Fields: reason. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's session teardown. Fields: reason. Decides: no. Checked: unit; live not recorded in this table.

### Stop

- **Claude** — native. Source: Claude Code CLI. Fields: stop_hook_active, last_assistant_message. Decides: block keeps the model from stopping. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: codex turn/completed. Fields: stop_hook_active (false). Decides: no. Checked: unit; live not recorded in this table. Limit: a block cannot continue the turn.
- **Antigravity** — native. Source: agy Stop. Fields: terminationReason. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### StopFailure

- **Claude** — native. Source: Claude Code CLI. Fields: error, error_details, last_assistant_message. Decides: no (output and exit code are ignored). Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: codex turn/completed, failed. Fields: error, error_details, last_assistant_message. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — native. Source: agy Stop with terminationReason ERROR. Fields: error, error_details, last_assistant_message. Decides: agy's own output schema: decision and reason, updatedInput, injectSteps, overwriteResult, terminationBehavior. Checked: unit; live not recorded in this table.

### SubagentStart

- **Claude** — native. Source: Claude Code CLI. Fields: agent_id, agent_type. Decides: cannot block. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: a turn of a subagent thread the session owns started. Fields: agent_id, agent_type. Decides: no. Checked: unit; live not recorded in this table. Limit: Bridge observes it after codex: the output is not applied.
- **Antigravity** — bridge. Source: invoke_subagent allowed in agy's PreToolUse. Fields: agent_id, agent_type. Decides: no. Checked: unit; live not recorded in this table. Limit: Bridge observes it after agy: the output is not applied.

### SubagentStop

- **Claude** — native. Source: Claude Code CLI. Fields: agent_id, agent_type, agent_transcript_path, stop_hook_active, last_assistant_message. Decides: block keeps the subagent from stopping. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: that turn ended, or the subagent's thread ended mid-turn. Fields: agent_id, agent_type, stop_hook_active (false), last_assistant_message. Decides: no. Checked: unit; live not recorded in this table. Limit: a block cannot keep the subagent working.
- **Antigravity** — bridge. Source: the child's Stop for an asynchronous call, PostToolUse for a blocking one. Fields: agent_id, agent_type, stop_hook_active (false), last_assistant_message. Decides: no. Checked: unit; live not recorded in this table. Limit: a block cannot keep the subagent working.

### PreCompact

- **Claude** — native. Source: Claude Code CLI. Fields: trigger, custom_instructions. Decides: blocks the compaction. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: the chat's /compact, or codex's compaction item started. Fields: trigger, custom_instructions (empty). Decides: no. Checked: unit; live not recorded in this table. Limit: a block does not stop the compaction.
- **Antigravity** — bridge. Source: the chat's /compact delivered to agy's terminal. Fields: trigger (manual), custom_instructions (empty). Decides: no. Checked: unit; live not recorded in this table. Limit: manual only: agy compacting on its own gives no fact before it; a block does not stop the compaction.

### PostCompact

- **Claude** — native. Source: Claude Code CLI. Fields: trigger, compact_summary. Decides: no. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: codex's compaction item completed. Fields: trigger. Decides: no. Checked: unit; live not recorded in this table. Limit: compact_summary is not supplied.
- **Antigravity** — bridge. Source: agy's compaction step. Fields: trigger. Decides: no. Checked: unit; live not recorded in this table. Limit: compact_summary is not supplied.

### PermissionRequest

- **Claude** — native. Source: Claude Code CLI. Fields: tool_name, tool_input, tool_use_id, permission_suggestions. Decides: allow or deny through its decision object. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: Bridge's workspace permission card or plan approval. Fields: tool_name, tool_input, tool_use_id (from the MCP call). Decides: a deny, failure or timeout blocks the call; an allow still needs the person. Checked: unit; live not recorded in this table. Limit: updatedInput and updatedPermissions are refused; calls allowed or denied by a rule skip the event.
- **Antigravity** — bridge. Source: Bridge's workspace permission card or plan approval. Fields: tool_name, tool_input, tool_use_id. Decides: a deny, failure or timeout blocks the call; an allow still needs the person. Checked: unit; live not recorded in this table. Limit: updatedInput and updatedPermissions are refused; calls allowed or denied by a rule skip the event.

### PermissionDenied

- **Claude** — native. Source: Claude Code CLI. Fields: tool_name, tool_input, tool_use_id, reason. Decides: retry tells the model it may try again. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no auto-mode classifier for this engine: its permission modes are rules and the person's answer, and the client reports a refusal as one reason string that does not tell a person's rejection from a rule or a transport error.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no auto-mode classifier for this engine: its permission modes are rules and the person's answer, and the client reports a refusal as one reason string that does not tell a person's rejection from a rule or a transport error.

### MessageDisplay

- **Claude** — native. Source: Claude Code CLI. Fields: turn_id, message_id, index, final, delta. Decides: displayContent replaces the text on screen. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: a complete assistant message of the chat's journal left for the page in the live tail; history, a restored chat and a reconnect are replay and are not reported. Fields: message_id (the journal record), index (0), final (true), delta (the whole text), turn_id (the journal record of the prompt that opened the turn, when this server run delivered it). Decides: displayContent replaces live text. Checked: unit; pending live. Limit: one call per message after it is complete, as Claude Code runs without a terminal, not per batch of streamed lines; the first successful displayContent in declaration order updates the connected view only (up to 262144 UTF-16 units); the original can appear first and is retained for replay; a message that completes while no page is connected is reported only if the live tail delivers it once a page is back, and not when the page receives it as history; subagent messages are not reported; the default timeout is 600 s as for every hook Bridge runs, not 10 s.
- **Antigravity** — bridge. Source: a complete assistant message of the chat's journal left for the page in the live tail; history, a restored chat and a reconnect are replay and are not reported. Fields: message_id (the journal record), index (0), final (true), delta (the whole text), turn_id (the journal record of the prompt that opened the turn, when this server run delivered it). Decides: displayContent replaces live text. Checked: unit; pending live. Limit: one call per message after it is complete, as Claude Code runs without a terminal, not per batch of streamed lines; the first successful displayContent in declaration order updates the connected view only (up to 262144 UTF-16 units); the original can appear first and is retained for replay; a message that completes while no page is connected is reported only if the live tail delivers it once a page is back, and not when the page receives it as history; subagent messages are not reported; the default timeout is 600 s as for every hook Bridge runs, not 10 s.

### Elicitation

- **Claude** — native. Source: Claude Code CLI. Fields: mcp_server_name, message, mode, url, elicitation_id, requested_schema. Decides: accept, decline or cancel before the dialog; exit 2 declines. Checked: unit, a real MCP server process and live on the stand (1.0.182 candidate), for a server the Bridge client runs: a form question accepted, one declined, a URL question answered; a command hook that answered alone ran once and opened no card. Limit: the CLI runs it for MCP servers it connects to; a server the Bridge client runs does not reach the CLI: the client relays its question and Bridge runs the command and http declarations itself (prompt and agent declarations do not run for it); a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook.
- **ChatGPT** — bridge. Source: codex's mcpServer/elicitation/request (an MCP server or app that codex runs asks the person), and the Bridge client's relay: an MCP server the client runs (the tools behind the Bridge gateway) asks while this chat's tool call to it is in flight. Fields: mcp_server_name, message, mode (form or url), url, elicitation_id, requested_schema. Decides: accept, decline or cancel answers before the card, which is then not shown and runs no ElicitationResult; exit 2 or decision:block declines. Checked: unit, a real MCP server process and live on the stand (1.0.182 candidate): a form question accepted on the card; a command hook that answered alone ran once and opened no card. Limit: client relay: a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook; a client or server older than the relay also asks in the client's form; codex's device verification requests are declined without a hook.
- **Antigravity** — bridge. Source: the Bridge client's relay: an MCP server the client runs (the tools behind the Bridge gateway) asks while this chat's tool call to it is in flight. Fields: mcp_server_name, message, mode (form or url), url, elicitation_id, requested_schema. Decides: accept, decline or cancel answers before the card, which is then not shown and runs no ElicitationResult; exit 2 or decision:block declines. Checked: unit, a real MCP server process and live on the stand (1.0.182 candidate): a form question accepted on the card; a command hook that answered alone ran once and opened no card; a link cut while the card waited gave one cancel. Limit: a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook; a client or server older than the relay also asks in the client's form; a server agy runs itself asks agy, and none of agy's hook callbacks reports that question.

### ElicitationResult

- **Claude** — native. Source: Claude Code CLI. Fields: mcp_server_name, action, content, mode, elicitation_id. Decides: replaces the person's action and content; exit 2 declines. Checked: run by the CLI; Bridge only relays the declaration. Limit: the CLI runs it for MCP servers it connects to; a server the Bridge client runs does not reach the CLI: the client relays its question and Bridge runs the command and http declarations itself (prompt and agent declarations do not run for it); a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook.
- **ChatGPT** — bridge. Source: the person's answer on the chat card of that request. Fields: mcp_server_name, action, content, mode, elicitation_id. Decides: replaces the person's action and content, or declines (exit 2, decision:block); not run for a request withdrawn before an answer. Checked: unit, a real MCP server process and live on the stand (1.0.182 candidate): ran once after the person answered the card.
- **Antigravity** — bridge. Source: the person's answer on the chat card of that request. Fields: mcp_server_name, action, content, mode, elicitation_id. Decides: replaces the person's action and content, or declines (exit 2, decision:block); not run for a request withdrawn before an answer. Checked: unit; pending live. Limit: follows Elicitation: a question is relayed only when the chat that asks is known: the server asks it on the stream of that chat's call, or one chat alone has a call to that server in flight that does not wait for an answer already; otherwise it is asked in the client's own form and runs no hook; a client or server older than the relay also asks in the client's form; a server agy runs itself asks agy, and none of agy's hook callbacks reports that question.

### TaskCreated

- **Claude** — native. Source: Claude Code CLI. Fields: task_id, task_subject. Decides: exit 2 rolls the creation back. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: TodoWrite approved through the Bridge gateway, with a stable taskId. Fields: task_id, task_subject. Decides: a block stops the whole replacement. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: TodoWrite approved through the Bridge gateway, with a stable taskId. Fields: task_id, task_subject. Decides: a block stops the whole replacement. Checked: unit; live not recorded in this table.

### TaskCompleted

- **Claude** — native. Source: Claude Code CLI. Fields: task_id, task_subject. Decides: exit 2 keeps the task from completing. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: TodoWrite approved through the Bridge gateway, with a stable taskId. Fields: task_id, task_subject. Decides: exit 2, a block, a failure or a timeout stops the whole replacement. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: TodoWrite approved through the Bridge gateway, with a stable taskId. Fields: task_id, task_subject. Decides: exit 2, a block, a failure or a timeout stops the whole replacement. Checked: unit; live not recorded in this table.

### TeammateIdle

- **Claude** — native. Source: Claude Code CLI. Fields: teammate_name, team_name. Decides: exit 2 keeps the teammate working. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — bridge. Source: an owned child thread went from active to idle. Fields: agent_id, agent_type, teammate_name, team_name. Decides: no. Checked: unit; live not recorded in this table. Limit: a command cannot resume the child or veto its idle state.
- **Antigravity** — bridge. Source: a child's Stop with fullyIdle, after its creation receipt. Fields: agent_id, agent_type, teammate_name, team_name. Decides: no. Checked: unit; live not recorded in this table. Limit: a command cannot resume the child or veto its idle state; errors and cancelled jobs give no event.

### Setup

- **Claude** — native. Source: Claude Code CLI. Fields: trigger. Decides: no. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge starts this engine without an init or maintenance launch, so there is nothing to report.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge starts this engine without an init or maintenance launch, so there is nothing to report.

### DirectoryAdded

- **Claude** — native. Source: Claude Code CLI. Fields: directory, source. Decides: no (the directory is already added). Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: a Bridge chat has one workspace folder: this engine has no /add-dir and no register_repo_root request.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: a Bridge chat has one workspace folder: this engine has no /add-dir and no register_repo_root request.

### InstructionsLoaded

- **Claude** — native. Source: Claude Code CLI. Fields: file_path, memory_type, load_reason, globs, trigger_file_path, parent_file_path. Decides: no. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge merges the synced CLAUDE.md and AGENTS.md into one developer-instructions text, and codex reports no load of a file (path, scope, reason) for it or for the files it reads itself.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge writes one GEMINI.md that agy reads itself; agy reports no load of a file, and a written file is not a loaded one.

### ConfigChange

- **Claude** — native. Source: Claude Code CLI. Fields: source, file_path. Decides: block skips the reload (not for policy settings). Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: the settings files are on the client; Bridge receives an account-level sync upload, not a change of this session's file, and has no per-session reload to report or block.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: the settings files are on the client; Bridge receives an account-level sync upload, not a change of this session's file, and has no per-session reload to report or block.

### CwdChanged

- **Claude** — native. Source: Claude Code CLI. Fields: old_cwd, new_cwd. Decides: watchPaths; cannot block. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge keeps the session folder fixed after launch, and the client-side shell tool reports no change of its working directory to the server.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge keeps the session folder fixed after launch, and the client-side shell tool reports no change of its working directory to the server.

### FileChanged

- **Claude** — native. Source: Claude Code CLI. Fields: file_path, event. Decides: watchPaths; cannot block. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: the watched files are on the client host: the server cannot watch them and the client sends no file-change message.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: the watched files are on the client host: the server cannot watch them and the client sends no file-change message.

### WorktreeCreate

- **Claude** — native. Source: Claude Code CLI. Fields: name. Decides: the hook creates the worktree and returns its path; a failure fails the creation. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: not implemented: Bridge's EnterWorktree tool creates the worktree on the client (hooks see it as PreToolUse and PostToolUse). Claude Code lets this hook create the worktree and return its path; running it after Bridge's own creation would create a second one.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: not implemented: Bridge's EnterWorktree tool creates the worktree on the client (hooks see it as PreToolUse and PostToolUse). Claude Code lets this hook create the worktree and return its path; running it after Bridge's own creation would create a second one.

### WorktreeRemove

- **Claude** — native. Source: Claude Code CLI. Fields: worktree_path. Decides: a failing hook keeps the worktree while its directory exists. Checked: run by the CLI; Bridge only relays the declaration.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: follows WorktreeCreate: only a worktree made by a WorktreeCreate hook is removed through this event.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: follows WorktreeCreate: only a worktree made by a WorktreeCreate hook is removed through this event.

### BridgeReconnect

- **Claude** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **ChatGPT** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.

### MicAudioDetected

- **Claude** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.

### ConnectorStatusChanged

- **Claude** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **ChatGPT** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.

### AutoUpdateAvailable

- **Claude** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.
- **ChatGPT** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.
- **Antigravity** — unavailable. Source: none. Fields: none. Decides: no. Checked: not applicable. Limit: Bridge has no producer for this event.

### PluginInstalled

- **Claude** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **ChatGPT** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.

### PluginUninstalled

- **Claude** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **ChatGPT** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.

### MarketplaceUpdated

- **Claude** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **ChatGPT** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.
- **Antigravity** — bridge. Source: Bridge's own event producer. Fields: the event payload. Decides: no. Checked: unit; live not recorded in this table.

<!-- hook-table:end -->
