# Bridge tests under load

The acceptance target is three consecutive complete runs of server, extension,
webview and workspace tests while CPU contention remains active. Test deadlines
are unchanged. Failed runs are retained as evidence, never automatically retried.
Changes affect tests and test helpers except for the separately committed PTY
exit-listener defect described below.

## Causes and barriers

| Test or helper | Cause / evidence | Change and retained assertion |
| --- | --- | --- |
| Server `session-client` and its subclasses | The WebSocket upgrade and first frame can arrive in one packet. Installing message listeners after awaiting `open` loses the frame. | Construct the client and subscribe before awaiting `open`; a regression test sends the upgrade and first frame together. |
| Server Codex input | Sleeps guessed when a key, queued input or driver callback had run; output frames can split at arbitrary byte boundaries. | Await handler/queue/driver barriers and aggregate output bytes; retain ordering, output assertions and the existing 5-second output deadline. |
| Server Codex recovery and fake CLI | A fixed startup delay could expire before the test queued its prompt. Timer tests also depended on host scheduling. | Give the fake CLI its own loopback port (`0`), hold startup until the test releases it, and close gate sockets/server. Drive the specific recovery timer and injected clock deterministically. |
| Server conversation sync | A 20 ms sleep and event-loop tick did not prove serialization or driver selection; weak references could disappear during GC. | Await entered/queued/driver-selected signals and the serialization queue; hold live test manifests strongly. |
| Server engine registry / MCP tasks | Heavy dynamic imports consumed timed setup hooks. A zero-delay timer did not prove session destruction. | Import the graph before timed hooks, isolate the engine fixture root and await `session:destroyed`. |
| Server navigation | Splitting the case matrix and seeding once still left real synchronous journal writes, renames and directory cleanup in every permutation. The lead's loaded check passed only 16/28 runs. | Use a scoped in-memory filesystem for navigation permutations while retaining the real journal serialization, atomic publication and reopen logic. Keep a separate real-disk persistence test and injected record/pointer publication failures. |
| Server download stream | A real 1 ms deadline tested scheduler latency rather than stream behavior. | Inject the clock and sleep; keep deadline behavior covered separately. |
| Server resume slug | A long isolated Windows HOME changed a reversible slug fixture into a hashed slug. | Use a short logical root with real isolated disk storage. Existing long-path tests retain hashed-slug coverage. |
| Server missing SessionStart script | Reproduced in the first full loaded run: Antigravity did not deliver the hook inside 3 seconds while its CLI and native relay were still booting. Additional elapsed-time assertions measured machine speed. | Await entry into the real hook dispatcher before the unchanged transport deadline. Require chat B's actual reply before releasing chat A's hook, then require A's reply, readiness, one warning and correct routing. |
| Extension `hooks/direct-node.test.ts` | The synthetic probe called `process.exit()` immediately after writing a large environment JSON to a pipe. Cleanup retried directory deletion and swallowed failures while timed-out processes could still be closing. | Set `exitCode` so stdout drains; register every spawned child's `close` immediately, settle environment capture, dispose warm shells and await closure before removing the fixture. Shell/direct equality and timeout outcome checks remain. |
| Extension `ws/mcp-image-read.test.ts`, `ws/mcp-skills.test.ts` | Requested regression coverage. Both files passed in the initial loaded baseline; no local failure is claimed. | Include the entire extension suite in every loaded round, retaining image limits, permission and cancellation checks. |
| Workspace process lifecycle (`runtime.test.ts`) | A 250 ms sleep did not establish that the host remained functional after both views disconnected. | Require a real successful tool response with zero views before checking live shell/upstream ownership. All four shutdown/detach variants remain. |
| Workspace runtime-process fixture | Cleanup subscribed to `exit` after a synchronous Windows tree kill, potentially missing it; `exit` does not guarantee stdio closure. | Subscribe to `exit` and `close` immediately after fork. Await `close` before directory cleanup, keeping the existing 5-second failure deadline. |
| Workspace `session-restart.test.ts` | The second tab could be persisted before its connection event. Socket termination and login response disposal were not awaited before process shutdown. | Await the second tab's connected state, consume the login body, subscribe before terminating each socket and await runtime `close` through shutdown and crash/restart. |
| Server DuckDB fixtures and setup | Each independent database inherited a machine-wide native thread pool. Multiple Vitest forks multiplied that pool during the complete loaded run, which also reported a native worker crash. | Give each fixture one DuckDB thread and small direct test databases an explicit memory budget. Keep pool configuration behavior covered by its dedicated tests. |
| Server admission after watcher failure (product defect) | Watcher setup could throw after registration but before the PTY exit listener was installed. The exited process occupied admission capacity until the kill watchdog fired. The event-based regression failed before the fix. | Commit `a65db3dbe` installs the exit listener immediately after registration; announce creation only after setup succeeds. Assert capacity is returned by PTY exit without advancing the watchdog. |
| Server Antigravity startup | MCP initialization alone did not prove the interactive prompt was ready. The helper could dismiss a startup panel before the fake CLI accepted the key. | Require the input coordinator's `promptReady` together with MCP initialization and no active submission; preserve the existing 15-second deadline and first-message tool assertions. |
| Server fake CLI and elicitation fixtures | Child exit and stdio closure were observed too late, and startup had an unrelated default one-second polling assertion. | Subscribe to `close` at spawn, await closure before deleting logs, close HTTP connections and await outstanding hook work. Queued commands already wait for SessionStart; retain hook order assertions. |
| Server projection / cost matrices | Many independent cases shared one test deadline. Splitting replay cases also exposed shared event UUIDs across cases. | Parameterize the unchanged case matrix and give each replay its own conversation and event identifiers; retain all usage, truncation and deduplication assertions. |
| Server component entry limit | The entry-count assertion first created 2,001 real files, although it only needed directory metadata. | Supply synthetic directory entries and keep one real skill file; preserve the limit failure and separate file-reading coverage. |
| Server navigation byte budget | Forty durable state writes measured disk latency inside the incremental byte-count assertion. | Track the same writes and reads in an in-memory filesystem for this case; retain the byte bound and reopening assertion. Real persistence has separate coverage. |
| Server account / owner writer imports | Cold server transforms consumed a test's timed setup and query budget. | Import the tested graph at module initialization; keep query and ownership assertions unchanged. |
| Extension background map | A mocked process launcher still created 100 real script files before checking map limits. | Mock script-file creation alongside the existing fake launcher; retain limit, removal and background process assertions. |
| Extension incident diagnostics | The privacy/rotation test appended 14,000 records just to reach the rotation threshold. | Seed valid sanitized records near the threshold, then emit real observer events; retain file count, size, JSON and privacy assertions. Append-time rotation remains covered separately. |
| Extension skills cache | The concurrency assertion created 128 real files before reading them. | Supply directory metadata and asynchronous read completions; assert 128 reads and a peak strictly above one and no more than 16. |
| Extension Glob result cap | The 100-of-120 assertion created 120 files and launched enumeration before testing result formatting. | Supply 120 enumerated paths and metadata; run the real selection and formatting. Enumeration and metadata have separate integration coverage. |
| Extension draft ownership | Four fresh hosts exercised real disk persistence with repeated durable syncs unrelated to ownership. | Keep real files and restart reads; stub `fsync` in this ownership suite. Atomic-state tests retain durability coverage. |
| Server / extension worker resources | Each integration fork owns databases, PTYs and shell descendants; unbounded extension workers and four server forks amplified native resource contention in full runs. | Bound these two integration pools to two workers. All cases and the four external CPU load workers remain enabled. |
| Server Antigravity module reset | Resetting Vitest modules left the fixture driver holding an old coordinator graph. An earlier prompt also matched before the MCP panel closed. | Reload the complete runtime graph after reset and require a new prompt following the MCP panel. |
| Server slug setup | Cold dynamic imports consumed the property-test and large-file case budgets. | Load the fixture graph in setup, retaining all 60 randomized cases and the 8 MB input. |
| Server interrupt / extension foreground cancellation | Real Windows `taskkill /T` depended on WMI latency. A PowerShell observer was also booted for each cancellation; a real deadline could expire before the synthetic descendant started. | Share the existing tree-kill double through `packages/test-support`, retaining real child processes and exit assertions. Keep one waitable-handle observer per server fixture; advance only parent deadline timers after descendant readiness in extension cases. |
| Extension direct-node teardown | Cleanup for the entire file accumulated timed-out shell processes inside one hook budget. | Settle captures, dispose shells and await recorded child closure after each case. |
| Extension SSE deadlines | Wall-clock progress intervals raced the idle deadline under CPU contention. | Acknowledge every progress frame before sending the next; trigger the total-deadline signal after real progress and separately retain the real Undici idle-timeout assertion. Assert the configured deadline values. |
| Workspace terminal reattach | The fixture wrote commands before the initial Windows shell prompt and guessed that output happened after detach using 400 ms. | Await the specific PTY's prompt, signal the child after detach and await its output acknowledgement plus the retained screen. |
| Server engine-switch transactions | The synchronous fixture writer still paid the native writer's stability window on every switch. Its fake PTY also finalized a replacement sharing the old session ID, and hook receipts were never delivered. | Acknowledge the synchronous interrupt before real text recovery; retain native settling coverage in `switch-turn.test.ts`. Match the driver's `isRestarting` exit guard, deliver hook receipts and await closing/hibernation instead of sleeps or elapsed-time assertions. |
| Server session admission | Every case reset and cold-loaded the runtime graph inside its setup budget. Clearing session records skipped PTY closure; one microtask did not establish that exit released capacity. | Load the initial graph before timed cases and reload only when the configured limit changes. Use an isolated home, await real hibernation during cleanup and await the fake PTY's exit receipt in the watcher-failure regression. |

## Reproduction

The next full loaded round on `f7f0141bd` passed engine-switch transactions and
session admission (160 passed, one skipped), but exposed further fixture issues:

| Suite | Cause | Correction |
| --- | --- | --- |
| Antigravity policy | The idle deadline began while the test itself held the hook during two configuration publications. | Await submission/busy first; begin the idle wait after releasing the hook. |
| Session server teardown | HTTP server closure did not close externally created upgraded sockets and MCP streams. | Track and destroy the fixture's connections after session and engine shutdown. |
| Configuration recovery and skills sync | Independent scopes and crash boundaries shared one test deadline; timed-out requests continued after their directories were removed. | Give independent scenarios separate cases and drain outstanding route work before cleanup. |
| Rollup windows | Cases shared one mutable database, so work left running after a deadline corrupted later comparisons. Rebuild comparison submitted eleven separate native queries. | Own the database per case and batch snapshot/comparison queries. |
| Antigravity task hooks | Completion veto, confirmation and creation policy scenarios shared one deadline despite independent state. | Run each policy scenario with its own chat and assertions. |
| Permission dispatch, skill overlays and extension result delivery | Cold chat creation or file setup consumed the assertion's default deadline. | Establish the fixture in setup; keep the original assertion deadlines. |
| Extension direct-node teardown | A timeout response arrived before Git Bash's probe descendant terminated; its cwd and inherited pipes could remain open. | Give each case a private probe lifetime socket; close it at cleanup, then await child close before removing the cwd. |
| Extension marketplace | Independent exclusion options and broken/healthy marketplace scenarios shared setup and assertion deadlines. | Set up each fixture in its hook and separate independent scenarios. |
| Extension ripgrep comparisons | Four simultaneous comparisons each created a native search pool sized for the whole machine to search 24 fixture files. | Use one search thread per fixture process, retaining every comparison and the original process deadline. |
| Dashboard cache setup | Cold controller imports consumed the database hook's budget; a timed-out setup could still be using DuckDB when teardown closed the native instance. | Import controllers before the timed fixture and await outstanding preparation before closing the database. |
| Plan gateway cold import | A synchronous child import imposed a separate 30-second wall-clock cutoff on cold TypeScript compilation. | Prepare the cold import asynchronously and await process closure, including its pipes, before checking the export. |
| Marketplace reload ordering | The assertion budget included both initial cache publication and a second launch; every successful mocked pull also forced a synchronous durability flush unrelated to publication ordering. Timed-out refresh work could outlive cleanup. | Establish publication in setup, assert the unchanged launch separately, retain real file copies/atomic renames while stubbing the durability flush, and drain refresh work before removing its home. |
| Extension Git fixtures | Every case repeated native Git launches to initialize a repository and enter its worktree. Even moving init/add/commit into a shared timed hook exceeded 10 seconds under load. Timed-out setup could still use the directory being removed. | Write an immutable minimal committed seed without subprocesses, copy an independent repository for each case, and drain native operations before cleanup. Real Git still creates, checks and removes each linked worktree. |
| Goal caption language | The English-content assertion also examined the timestamp, whose language follows the host locale. | Assert English inside the goal card while retaining the whole-row duplicate-caption check. |
| Engine accounting matrix | The loaded `b6e9f3ebf` round timed out both Antigravity cases. One five-second case combined real fixture ingestion with six independent storage/dashboard assertions; the next combined fixture ingestion, rollup publication and pricing. Focused follow-up also exhausted route setup while importing the unrelated live PTY graph. | Prepare real transcripts and await rollup publication in separate setup phases, then assert each independent view under the unchanged default deadlines. Supply an empty live-session inventory for this completed-transcript fixture. Await preparation and drain rollups before closing DuckDB. All engine, usage, cost and pricing assertions remain. |
| Workspace packed archive | Git Bash selects GNU tar, which treats an absolute Windows drive prefix as a remote host (`Cannot connect to C: resolve failed`). The test ignored its exit status and compared empty stdout. | List the same real archive by basename with its directory as cwd and assert tar's successful exit before checking all four entries. |

Use the repository's `.node-version` and installed package dependencies. Run this
command through the required build-slot wrapper because package pretests and the
workspace test script build their fixtures:

```sh
node extensions/claude-bridge/packages/test-support/load-suites.mjs \
  --npm /path/to/npm-cli.js --logs /private/evidence/bridge-load \
  --rounds 3 --workers 4
```

The coordinator starts four worker threads and awaits their readiness before any
suite. Each worker alternates 75 ms of CPU work with 25 ms of idle time throughout
all rounds. `summary.json` records Node version, start time, per-suite exit codes,
durations, log paths and actual worker CPU usage. Separate logs contain complete
test output. Each package retains its existing isolated-home setup. The runner
finishes the current round after a failure and stops; it does not retry a suite.

## Initial evidence (2026-12-17)

The complete baseline on `d07e7098e` used Node 26.15.0 and the four workers above:

| Suite | Result | Counts |
| --- | --- | --- |
| Server | Failed: missing SessionStart script / Antigravity | 6,359 passed, 1 failed, 58 skipped |
| Extension | Passed | 2,399 passed, 13 skipped |
| Webview | Passed | 1,739 passed |
| Workspace | Passed | 276 passed, 9 skipped |

Focused checks after the fixes passed: all three missing-SessionStart engines;
all 14 tests across direct-node, mcp-image-read and mcp-skills; all five workspace
lifecycle/restart scenarios. Full loaded acceptance is recorded with the PR's
exact validation evidence; an isolated pass does not count as a loaded round.

## Navigation follow-up (2026-12-18)

On a 20-logical-CPU Windows host, four concurrent Vitest processes ran alongside
12 continuously busy, normal-priority CPU worker threads (Node 26.15.0).
All 20 navigation runs passed: 109 tests per run, including real-disk persistence;
wall time was 1,486–2,901 ms and the longest individual test took 129 ms.
No test or hook timeout was increased. The server TypeScript check also passed.

The local unchanged baseline on `480bffbd9` failed all four runs before collecting
tests (`Timeout starting forks runner`, 668–718 seconds). This startup failure
does not establish a before/after navigation-body comparison; the separate lead
measurement above is the evidence for the remaining disk-dependent test bodies.

The unchanged direct-node suite was measured separately under the same load:
17/20 runs passed. Three runs reached the existing 60-second deadline in
`node.exe and a quoted word with a space` (62.6–62.8 seconds). These results do
not establish direct-node stability or complete-suite loaded acceptance.
