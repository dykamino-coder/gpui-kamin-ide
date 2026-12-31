# @kaminide/bridge-browser-client

Framework-agnostic browser client of a Kamin Bridge workspace host
([`@kaminide/bridge-workspace-host`](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/workspace/HEADLESS.md) or the bundled
workspace container). It is the transport the KaminADE browser UI itself uses:
the same `/bridge` socket, the same `invoke` / `send` / `event` frames and the
same Module Federation preview renderer. No UI framework, no runtime
dependencies; React and the federation runtime are injected only for preview
rendering.

The original request and its mapping to this package:
[STUDIO-CLIENT-SPEC.md](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/browser-client/STUDIO-CLIENT-SPEC.md).

## Install

Each KaminADE GitHub Release `kaminide-v<app version>` carries
`kaminide-bridge-browser-client-<version>.tgz`, where `<version>` is the Bridge
server version of that release and equals the version of the matching
`kaminide-bridge-workspace-host-<version>.tgz`. Use the same version on both
sides.

## Client

Subscribe before connecting. During `sync()`, the host sends the active chat's
existing messages and submission updates through the same listeners as live
updates. This example uses the browser console on HTTPS or localhost.

```ts
import { createBridgeClient } from '@kaminide/bridge-browser-client'

const client = createBridgeClient() // same origin
client.onJsonlEntries((tabId, entries) => console.log(tabId, entries))
client.onStreaming((tabId, entry) => console.log(tabId, entry))
client.onSubmission((tabId, update) => console.log(tabId, update.id, update.state))

await client.connect() // the cookie session must already exist
const { active } = await client.sync()
const tab = active ?? await client.createTab()
client.submitPrompt(tab, 'Build a landing page with a form', crypto.randomUUID())
```

| Member | Frame |
| --- | --- |
| `connect()` / `disconnect()` / `connectionState` / `onConnectionState()` | `WS /bridge` |
| `sync()` → `{ tabs, active }` | send `workspace:sync`, resolves at `workspace:snapshot-end` |
| `tabs()`, `activeTabId()`, `onTabsChanged()` | `workspace:snapshot-start`, `tab:list-changed`, `tab:switched` |
| `createTab({ cwd, engine })` | invoke `tab:create`; optional engine selects the agent, omission uses the host default |
| `resumeSession(conversationId, { cwd, label })` | invoke `session:resume` |
| `switchTab(id)`, `closeTab(id)` | send `tab:switch`, `tab:close` |
| `submitPrompt(tab, text, submissionId?, original?)` | send `pty-submit-text` |
| `onSubmission((tab, update) => …)` | event `session:submission` |
| `submissionAction(tab, id, action, dialogEpoch?)` | send `submission-action` |
| `escapeSession(tab, ids?, 'restore')` | send `session:escape` |
| `submissionDraft(tab, id)`, `dismissQueued(tab, ids)` | invoke `submission:draft`, `workspace:queue-dismiss` |
| `claimRefusalRestores(tab, ids?)`, `resolveKeptRefusal(tab, id, action)` | invoke `submission:claim-restores`, `submission:resolve-kept` |
| `getWorkspaceDraft(tab)`, `updateWorkspaceDraft(tab, revision, value, over?)`, `dismissDraftNotice(tab)` | invoke `workspace:draft:get`, `workspace:draft:update`, `workspace:draft:dismiss` |
| `interrupt(tab)` | send `session:interrupt` |
| `onJsonlEntries`, `onStreaming`, `onStatus` | events `jsonl-entries`, `streaming-entry`, `jsonl-status` |
| `onMessageDisplay` | event `jsonl-display` (tab ID, journal UUID, replacement text for the current view only) |
| `onStreamingDelta` | event `streaming-delta` (only when the Bridge server streams for this credential) |
| `onActivity` (busy/idle), `onUsage` (model, effort, context, limits) | events `session:activity`, `session:usage` |
| `savedSessions()` | invoke `session:get-saved`; pass `conversationId` to `resumeSession` |
| `onPermissionRequest` (with `review`, an agent asks to change an extension: show what it says, without "always"), `respondPermission(id, 'allow_once' \| 'allow_session' \| 'always' \| 'deny', tab?)` | event `permission-request`, send `permission-response` |
| `onQuestion`, `answerQuestion(id, text, tab?)` | event `ask-user-question`, send `ask-user-response` |
| `onElicitation`, `respondElicitation(id, action, content?, tab?)` | event `elicitation-request`, send `elicitation-response` |
| `requestEngineModels(tab, engine)`, `onEngineModels(listener)` | subscribe first, then request a catalog per engine. Check `signedOut`, `unavailable` and `error` before offering a model |
| `setModel(tab, model, engine)`, `onEngineSwitchProgress(listener)`, `onSessionRestarted(listener)` | continue the same chat on the selected engine. A refusal arrives with `engineNotice` and no session id. Keep showing the previous engine until the host confirms the change |
| `setModel(tab, 'haiku')`, `setEffort(tab, 'low')`, `setToolPermissionMode(tab, 'ask')` | send `change-model`, `change-effort`, `change-permission-mode` |
| `saveImage(base64, mime)`, `saveAttachment(base64, name)` → path | invoke `save-clipboard-image`, `save-dropped-file` |
| `files.createDirectory(path)` → `{ created, path, mtimeMs }` | invoke `file-tree:create-dir` |
| `selectSubagent(tab, agentId \| null)`, `onSubagentEntries` | send `jsonl:subagent-select`, event `jsonl-subagent-entries` |
| `monitors.list()`, `monitors.log(id)`, `monitors.onEvent()` | invoke `monitors:list`, `monitors:get-log`; events `monitor:*` |
| `mcp.servers()`, `mcp.ready()`, `mcp.onServersChanged()` | invoke `mcp:get-servers`, `mcp:status`; event `mcp:servers-changed` |
| `mcp.addServer(config)`, `mcp.updateServer(id, patch)`, `mcp.removeServer(id)`, `mcp.setServerEnabled(id, on)`, `mcp.testServer(id)` | invoke `mcp:add-server`, `mcp:update-server`, `mcp:remove-server`, `mcp:toggle-server`, `mcp:test-connection` |
| `mcp.resources(id)`, `mcp.readResource(id, uri)`, `mcp.prompts(id)`, `mcp.getPrompt(id, name, args?)` | invoke `mcp:list-resources`, `mcp:read-resource`, `mcp:list-prompts`, `mcp:get-prompt` |
| `mcp.oauthStatus(id)`, `mcp.oauthDisconnect(id)`, `mcp.registry()`, `mcp.onActivity()` | invoke `mcp:oauth-status`, `mcp:oauth-disconnect`, `mcp:registry-list`; event `mcp-activity` |
| `skills.list()`, `skills.create(name, content)`, `skills.read(path)`, `skills.remove(path)` | invoke `skills:list`, `skills:create`, `skills:read`, `skills:delete` |
| `agents.list()` | invoke `agents:list` |
| `plugins.installed()`, `plugins.contents(dir)`, `plugins.install(name, marketplace, path)`, `plugins.uninstall(name, marketplace)`, `plugins.setEnabled(id, on)` | invoke `plugins:list-installed`, `plugins:inspect`, `plugins:install`, `plugins:uninstall`, `plugins:set-enabled` |
| `plugins.options(id)`, `plugins.saveOptions(id, values)` | invoke `plugins:get-options`, `plugins:save-options` |
| `plugins.marketplaces()`, `plugins.addMarketplace(name, source, auth?)`, `plugins.removeMarketplace(name)`, `plugins.updateMarketplace(name)`, `plugins.refreshMarketplaces()`, `plugins.browse(name)` | invoke `plugins:list-marketplaces`, `plugins:add-marketplace`, `plugins:remove-marketplace`, `plugins:update-marketplace`, `plugins:refresh-marketplaces`, `plugins:browse-marketplace` |
| `plugins.onMarketplaceUpdated()`, `plugins.onBrowseProgress()`, `plugins.onHooksAwaitingApproval()` | events `marketplace-updated`, `plugins:browse-progress`, `plugin-hooks-pending-approval` |
| `hooks.list()`, `hooks.listAll(cwd?)`, `hooks.save(draft)`, `hooks.remove(event, matcherIdx, handlerIdx)`, `hooks.test(draft)` | invoke `hooks:list`, `hooks:list-all`, `hooks:save`, `hooks:delete`, `hooks:test` |
| `hooks.library()`, `hooks.installTemplate(id)` | invoke `hooks:library`, `hooks:install-template` |
| `hooks.pendingPluginApprovals()`, `hooks.pluginApproval(id)`, `hooks.setPluginApproval(review, hashes)`, `hooks.pluginApprovalUpload(id)`, `hooks.putOffReview(review)` | invoke `hooks:list-pending-plugin-approvals`, `hooks:get-plugin-approval`, `hooks:set-plugin-approval`, `hooks:plugin-approval-upload`, `hooks:put-off-review` |
| `sources.found()`, `sources.list(source)`, `sources.take(source, keys, selection)`, `sources.leave(source, keys)`, `sources.onProgress()` | invoke `sources:found`, `sources:list`, `sources:take`, `sources:leave`; event `sources:progress`. For each transfer, pass a unique `selection.operation` and the selected keys’ `revisions` from the list the person reviewed. Older callers must refresh and ask for a selection again. |
| `extensions.list({ cwd? })`, `extensions.check({ id?, cwd? })`, `extensions.onChanged()` | invoke `extensions:list`, `extensions:check`; event `extensions:changed` |
| `extensions.install(source, { replace?, onProgress? })`, `extensions.update(id, { onProgress? })`, `extensions.enable(id)`, `extensions.disable(id)`, `extensions.remove(id)` → `{ item, server, version }` | invoke `extensions:install`, `extensions:folder`, `extensions:update`, `extensions:enable`, `extensions:disable`, `extensions:remove` |
| `invoke(channel, ...args)`, `send(...)`, `on(...)` | any channel of the KaminADE bridge API |
| `preview.state()`, `preview.onState()` | event `workspace:preview-state` |
| `preview.fetchState()`, `preview.unmount()` | `GET /preview/state`, `POST /preview/unmount` |

Channel names and argument shapes for the raw methods are the tables in
`packages/contracts/page-channels.ts` and `page-events.ts` of the source repository. Types `Tab`,
`JsonlEntry`, `JsonlStatus`, `PreviewState`, `McpServer`, `Skill`, `InstalledPlugin`,
`HookEntry` and the other types of these signatures are exported from the
package; do not import engine paths.

Use `respondPermission(requestId, decision, tabId)` to approve or decline
execution on the workspace host. The compatibility channels
`send('mcp-respond', requestId, result)` and `send('mcp-deny', requestId, reason)`
settle a unique legacy permission prompt with a client-supplied outcome.
They close the prompt without running the tool. The host ignores ambiguous
IDs, late replies, preparation reads and tasks owned by a durable executor.
After approval, the local executor owns the result through acknowledgement.

Connection semantics are those of the KaminADE browser UI:

- `connect()` relies on the workspace session cookie. Sign-in is done by the
  embedding site through the host's `POST /auth/login`; the client never sees
  credentials.
- Close code 4001 means the session ended (`authentication-required`), 4002 or
  4008 a protocol or size violation (`closed`). Both reject pending `connect()`
  calls; call `connect()` again after a new sign-in. Other losses reconnect with
  the Bridge clients' shared backoff. The first retry comes after 250 ms,
  then 1 s doubling to 30 s, each delay jittered. The count resets after a
  connection stays up 10 s. States: `offline` → `connecting` → `connected`.
  A visible page does not wait for the end of a long pause: while it is offline
  it asks `GET /auth/session` every 1.5 to 3 s, and at once when it is shown again
  or the browser is online again, and connects when the host answers again.
- A host without a live session for the cookie (never signed in, signed out,
  or restarted with in-memory sessions) accepts the `/bridge` upgrade and
  closes it at once with 4001; it sends no frame and runs no command. A close
  code is the only refusal a browser can read, so the client sees `connected`
  for a moment and then `authentication-required`, and a `connect()` call may
  resolve just before that. Follow `onConnectionState`, or ask
  `GET /auth/session` before `connect()`. Hosts older than this behaviour drop
  the handshake instead, which the client retries as an ordinary loss.
- An `invoke` pending during a loss rejects with an unknown outcome: the host
  may already have executed it. Nothing is replayed. After a reconnect the
  client sends `workspace:sync` (option `syncOnReconnect`, default on) and the
  snapshot arrives through the same subscriptions.
- A snapshot repeats the receipt of every message that is still on its way or
  shows something of its own (a local answer, a caption). A message that is over
  and adds nothing to its row comes only to the client that has not heard its
  outcome: the sync names those messages itself. Older clients get every receipt.
- Concurrent sync calls share one request until the snapshot starts. A call
  during replay waits for the next full snapshot. Each caller receives a copy.
  New hosts echo the positive integer `syncId` on each replay event, so a
  delayed reply cannot settle a retry. Older hosts must send one ordered
  start/end pair per request. Reconnect if an older host drops a whole replay.
  Connection loss rejects unfinished sync calls immediately. Explicit disconnect
  and terminal closes clear the cached tabs, selection and preview.
- Subscriptions survive reconnects and `disconnect()` / `connect()` cycles.

Chat semantics an embedding UI has to follow, checked live against a Bridge
server with the packaged client:

- Subscribe with `onSubmission` before calling `submitPrompt` with a unique ID.
  Track updates by tab and ID. A running turn can accept a prompt immediately
  or queue it. Offer only actions listed in the latest `update.actions`, passing
  its `dialogEpoch` for `close-dialog`. Use `onActivity` to track the turn.
- Use `submissionDraft` for the full text of a truncated message. Claim refused
  drafts once. Save edits against the revision from `getWorkspaceDraft` and
  check `accepted` before replacing local edits. After a disconnect, read the
  current state before retrying any change.
- Attachments are files in the workspace: save the bytes with `saveImage` or
  `saveAttachment` and append each returned path on its own line after the
  prompt text, as the KaminADE input bar does.
- `AskUserQuestion` waits for the card. `answerQuestion(id, text, tab)` completes
  the original tool call in the chat that asked.
- Pass the tab from the prompt callback as the last argument to each response.
  For example, use `respondElicitation(id, 'dismiss', undefined, tab)` to dismiss
  a prompt without content. Older clients can omit the tab when just one chat
  owns the request. If two chats share the same ID, both cards stay open until
  a response identifies the tab.
- `setToolPermissionMode` governs the workspace tools (Bash, Write, Edit, …)
  that run in the host; `'ask'` raises `onPermissionRequest`. The CLI's own
  permission mode is a separate setting of the Bridge server session.
- `/compact`, `/clear`, `/model` and other slash commands are prompts:
  `submitPrompt(tab, '/compact')`.
- Subagent transcripts are not pushed by default. The parent transcript carries
  the `Agent` tool result with `agentId: <id>`; `selectSubagent(tab, id)`
  streams that subagent's entries until `selectSubagent(tab, null)`. A running
  subagent has no result yet: select it by its `Agent` call id (`toolu_…`).
  Each entry carries `_toolUseId`, the `Agent` call that spawned it.
- Plugin monitors run in the workspace host while a session is open, are
  listed by `monitors.list()` and stopped when the session closes.
- Hooks run where the Bridge server routes them: `command` hooks of prompt,
  subagent and task events (`UserPromptSubmit`, `SubagentStop`, …) and of
  `PreToolUse` on CLI-internal tools run on the Bridge server, the others in
  the workspace; `host: 'local'` or `host: 'server'` overrides this. `http`
  hooks are requested by the CLI on the Bridge server, so their URL must be
  reachable from that server.
- CLI mods (plugins with a hooks module) are synced to the Bridge server's CLI
  with their file tree, so their hooks run there. Mod UI (`ui.render` panes,
  bands, status entries) is not supported: the client has no structured channel
  for it.

## Files

`files.createDirectory(path)` creates one directory in the workspace container
(channel `file-tree:create-dir`, one argument).

- **Path.** The same rule as `file-tree:rename`, `file-tree:list-dir` and the
  file viewer channels, not wider: a nonempty string, a relative path resolves
  against the workspace root, an absolute path stays absolute. The container is
  the boundary; there is no narrower sandbox for any of these channels.
- **Result.** `{ created: true, path, mtimeMs }` with the absolute path, the
  form `file-tree:list-dir` uses for its entries. When a directory (or a link
  to one) is already there, the call resolves with `created: false` and changes
  nothing, so a repeated call is safe.
- **Missing parent.** The call rejects; it creates exactly one level, like
  `file-viewer:write` and `file-tree:rename`, which never create parents. A
  mistyped path therefore cannot leave a tree behind. Create a nested path one
  level per call.
- **Errors.** As for `file-tree:rename`: the promise rejects with an `Error`
  whose message is the host's file-system error and starts with its code,
  e.g. `ENOENT: …` (missing parent), `EEXIST: …` (a file is at the path),
  `EACCES: …`, `ENOTDIR: …`. A wrong argument rejects with
  `Expected a nonempty container file path` or `Expected 1 file arguments`.

Listing, renaming, reading and writing are available through
`invoke('file-tree:list-dir' | 'file-tree:rename' | 'file-viewer:read' | 'file-viewer:write', …)`.

## Management: MCP, skills, agents, plugins, hooks

These groups manage what the agent can use in this workspace. Every member was
run against a workspace host without a window with the packaged client; state
lives in the workspace (`.claude/` of the project and `.kbridge/` of the host
user; the host user's `.claude/` is only a source to bring from), so the
embedding deployment decides what persists by what it mounts.

- **MCP servers** are run by the workspace host. `addServer` takes
  `{ name, type: 'stdio' | 'http' | 'sse' | 'ws', command?, args?, env?, url?, headers?, enabled }`
  and the host connects at once; `servers()` and `onServersChanged` carry
  `status`, `error` and `tools`. `updateServer` answers `null` for an unknown id. `testServer`,
  `readResource` and `getPrompt` answer `{ ok: false, error }` instead of
  rejecting. `registry()` lists the public MCP registry
  (`{ name, title?, description?, repository?, homepage?, install? }`); it
  needs outbound HTTPS from the host and answers `{ ok: false, error, servers }`
  without it. `onActivity` reports each tool call the host executes for a
  session: `pending`, then `completed` or `denied`.
- **All of them in one list**: `extensions.list()` returns
  `{ version, items, unreadable }`. An item has an `id` (`skill/tidy`,
  `project/skill/tidy`, `plugin/lint@shop`, `plugin/lint@shop/agent/judge`),
  whether it is on, the engines it runs on and what it lacks, with the way to
  mend it. An engine that is missing from `engines` was not checked; `unchecked`
  says why. So far the server reports only on plugins with hooks or agents.
  `check({ id? })` reads the files, connectors and server report anew
  first. `onChanged` tells the new version after the first `list()`; a file
  edited by hand sends no event.
  `install` takes `{ marketplace, name }`, `{ connector }`, `{ skill }`,
  `{ agent }` or `{ command }`, the last three as `{ name, text }`. When the user
  already has a skill, agent, command or connector with that id, it rejects with
  the code `EXTENSION_EXISTS` and changes nothing.
  `install(source, { replace: true })` puts the new one in its place: a skill's
  whole folder goes, with any scripts and notes in it, and the switch stays as it
  was. A plugin installs again without it, since its files are the marketplace's
  copy; its switch and options stay.

  A plugin or a skill can also come from the user's computer, as
  `{ files, name? }` (what `<input type="file" webkitdirectory>` gives, or
  `{ path, data }` objects) or as `{ zip, name? }` with a `Blob`:

  ```ts
  await client.extensions.install({ zip: input.files[0] }, {
    onProgress: ({ done, total }) => { /* bytes */ },
  })
  ```

  The host tells by the files whether it is a plugin (a manifest, or folders such
  as `skills` and `agents`) or a skill (`SKILL.md`), also when they lie one folder
  deeper, as in the archive of a repository. Such a plugin gets the id
  `plugin/<name>@local`; to update it, install the new files with `replace`.
  Up to 16,000 files and 128 MB are taken, without `.git`. The `node_modules` of
  a plugin come along, so its hooks and connectors start from them.
  A skill can have 2048 files and 4 MB of text. A broken archive or a refused
  folder leaves nothing on the host. A script that does all this is in
  `examples/install-extension.ts` of the repository.

  From a Git repository the host downloads it itself, with `ref` for a branch, a
  tag or a commit and `path` for one folder:

  ```ts
  await client.extensions.install({ git: 'https://github.com/owner/repository', ref: 'main', path: 'plugins/lint' })
  ```

  Only https addresses are taken, and none with a name or a token in it: Git on
  the host signs in by its own settings. No hook of Git runs, and links that lead
  out of the repository are left out. `onProgress` tells percent here. A plugin
  shows its `repository` with the commit in the list, and `update(id)` takes the
  newest commit of the same `ref`; a skill is only replaced by another install.
  An update that found nothing newer answers with `unchanged: true`.

  Changes run one after another and answer with the extension as it is then.
  `server` says whether the Bridge server took it: `accepted`, `failed` with the reason,
  `off` when the user does not send this kind, `not-needed` for a connector.
  Open chats get it when they are idle. A skill, agent or command that is off
  keeps its files and is left out of the upload. Parts of a plugin and files of
  a project cannot be changed here, except the switch of a connector.
  A host without this list rejects with
  "The workspace host is older than this client".
- **Skills**: `list()` returns project, user and plugin skills.
  `create(name, content)` writes `<project>/.claude/skills/<slug>/SKILL.md`
  and rejects when the skill exists; `read` and `remove` take the `path` of a
  listed skill, and `remove` rejects for plugin skills.
- **Agents**: `agents.list()` is read-only (project, user and plugin agents).
- **Plugins**: `addMarketplace(null, source)` keeps a marketplace under the name in its
  `marketplace.json`, as Claude Code does. When that is taken, it rejects with the code
  `MARKETPLACE_EXISTS`: give another name instead of null. Add a marketplace (`owner/repo`, a git URL, or an absolute
  directory inside the workspace host), `browse(name)` it, then
  `install(plugin.name, marketplace, plugin.path)`. `setEnabled` and
  `saveOptions` return `{ ok, restartRequired }`: open sessions pick the
  change up after a restart. `options(id)` returns the plugin's `userConfig` schema
  with stored values; values of `sensitive` fields are never returned.
  `removeMarketplace` deletes the host's clone of a git marketplace and the
  plugins installed from it; a directory marketplace is only forgotten, the
  folder stays.
- **Hooks**: `list()` is the user settings by event; `listAll(cwd?)` is every
  hook that applies (user, project, local, plugin) with its `source` and
  `editable`. `save({ event, matcher, handler, index? })` appends, or replaces
  the handler at `index`; `remove` addresses it by indexes from `list()`.
  `test(draft)` runs the handler once in the workspace host and returns its
  output. Plugin and project hooks run only after approval: `pendingPluginApprovals()` /
  `onHooksAwaitingApproval` give the hashes to pass to `setPluginApproval`.
  Its first argument is that review as you showed it: when the hooks or the
  stored approval have changed since, the host saves nothing and answers
  `{ ok: false, error }`; read the pending list again. The hooks of a project have
  the id `project:<folder>`; `pendingPluginApprovals(id)` gives that one review,
  also when it was answered. To withdraw a stored
  approval, pass `{ pluginId, approvedHashes: hashes }` with the `hashes` of
  `pluginApproval(id)`. A bare plugin id overwrites whatever is stored.
  `pluginApproval(id).hashes` may also hold the host's own `reviewed:<hash>`
  bookkeeping entries, and `approved` only says that an approval is stored:
  compare `hashes` with the pending ones.

Not included, with the reason:

| Channel | Reason |
| --- | --- |
| `skills:open`, `skills:show-in-folder` | Open the file in the KaminADE editor or the OS file manager; a workspace host without a window has neither. Use `skills.read`. |
| `plugins:install-local` | Starts with a folder dialog of the host window. Add the directory as a marketplace instead. |
| `mcp:oauth-connect` | Opens the sign-in page in a browser on the host and waits for the redirect on a loopback port of the host, which an embedded page cannot reach. `oauthStatus` and `oauthDisconnect` work. |
| events `mcp:loading`, `mcp:ready` | Declared but never sent by the host; use `mcp.ready()`. |
| `plugins:set-marketplace-auth`, `plugins:set-marketplace-autoupdate` | Served by the host and reachable through `invoke`; not typed here. |

## Preview

```ts
import { createPreviewRenderer, createPreviewView } from '@kaminide/bridge-browser-client/preview'
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as ReactClient from 'react-dom/client'
import * as JSXRuntime from 'react/jsx-runtime'
import * as JSXDevRuntime from 'react/jsx-dev-runtime'
import * as Refresh from 'react-refresh/runtime'
import { init, registerRemotes, loadRemote } from '@module-federation/enhanced/runtime'

const render = createPreviewRenderer({
  react: { React, ReactDOM, ReactClient, JSXRuntime, JSXDevRuntime, Refresh, version: React.version },
  federation: { init, registerRemotes, loadRemote },
})
const view = createPreviewView({ states: listener => client.preview.onState(listener), render })
container.append(view.element)
view.onChange(() => console.log(view.status, view.descriptor?.name, view.error))
```

The view mounts the remote the agent published with `preview_mount`, applies
props updates in place, remounts on a new revision, follows the remote's own
HMR through `/preview/remotes/<name>/ws`, and remounts a non-HMR remote 5 s
after its entry was rebuilt. `status` is `empty`, `unavailable` (dev server
down), `mounting`, `ready` or `error`. `reload()` remounts; `dispose()`
unmounts and stops following.

Requirements for preview rendering: React 19 with `react-refresh/runtime`
injected into the global hook before `react-dom` loads (remotes share this
exact React singleton), and `@module-federation/enhanced` runtime. These are
optional peer dependencies; the bundled KaminADE UI is tested with the versions
listed in the package's `peerDependencies`. Remotes are trusted same-origin
code.

## Host addresses behind a gateway

The default file view identity uses session storage per WebSocket origin and path.
The page’s own `/bridge` keeps its existing `workspace-file-view` key. A prefixed
or remote workspace starts with a separate key on first use after an upgrade.
Supply `fileViewIdentity` to manage this mapping yourself.

By default every address is a host path at the root of the page origin
(`/bridge`, `/preview/state`, `/preview/remotes/<name>/…`). When a gateway
publishes the host under a prefix, pass `base` to both APIs:

```ts
const base = { http: '/workspaces/42/files', ws: 'wss://live.example/workspaces/42' }
const client = createBridgeClient({ base })
const render = createPreviewRenderer({ react, federation, base })
```

```ts
interface HostBase { http?: string | URL; ws?: string | URL }
```

- **Rule.** A host path `/x` is requested as `<base.http>/x` over HTTP and as
  `<base.ws>/x` over WebSocket. The gateway removes its prefix and forwards
  `/x` unchanged; the host and the remotes are configured as without a
  gateway.
- **Values.** A URL or a path; a path resolves against the page (for the
  client, against its `origin` option). Query and fragment are dropped, a
  trailing slash is optional. `ws` also accepts `http(s):`, read as `ws(s):`.
  The two members are independent: either may be omitted, and they may name
  different prefixes or different hosts.
- **What goes through it.** In the renderer: the remote entry, the chunks,
  assets and hot-update files of the remote, the imports the remote resolves
  against its own address, and the HMR socket
  (`<base.ws>/preview/remotes/<name>/ws`). In the client: the `/bridge` socket,
  `preview.fetchState()` and `preview.unmount()`. No address is built anywhere
  else, and a path that would resolve outside its base (`..`, another host) is
  refused before a request is made.
- **Why a prefix and not a callback.** `fetch` and `createSocket` of the
  client replace the transport of requests the package makes itself. Most
  preview requests are not made by the package: the remote's bundler runtime
  and the browser load chunks, styles, images and relative imports, and they
  derive each address from the address of the entry (`publicPath: 'auto'`) or
  from the public path. Only a prefix is something that derivation can
  follow; a function called per request would never see those requests. One
  form therefore serves both APIs.
- **Remotes.** A remote with `publicPath: 'auto'` (the documented setup) needs
  nothing: its files follow the entry address. For a remote that names the
  host path itself (`publicPath: '/preview/remotes/<name>/'`) the renderer
  maps that public path into `base.http`. Addresses a remote writes out in
  full in its own code (`fetch('/preview/remotes/…')`, an absolute URL in CSS)
  are outside the renderer's reach; use relative ones.
- **Sign-in.** `base` moves addresses only. The preview entry is fetched with
  `credentials: 'same-origin'`, and the host's session cookie is bound to one
  origin, so a base on another origin works only when the gateway there
  authenticates the requests itself.

Without `base` nothing changes: the addresses and the remote's public path
are exactly as before.

## Responsibilities of the embedding page

- Serve the page from the workspace origin (or a reverse proxy that presents
  the host's exact `origin`): the socket, cookies and preview proxy are
  same-origin only. A gateway that publishes the host under a prefix is
  described in [Host addresses behind a gateway](#host-addresses-behind-a-gateway).
- Establish the cookie session before `connect()`, and handle
  `authentication-required` by signing in again.
- Render everything: the package draws nothing except the remote preview into
  the element you place.

## Build from source

Run these commands from the root of the [KaminADE repository](https://github.com/dykamino-coder/gpui-kamin-ide).

```sh
npm --prefix extensions/claude-bridge/packages/browser-client ci
npm --prefix extensions/claude-bridge/packages/browser-client test
npm --prefix extensions/claude-bridge/packages/browser-client run build
npm --prefix extensions/claude-bridge/packages/browser-client run pack:client
```

## Footprint

See [Footprint](https://github.com/dykamino-coder/gpui-kamin-ide/blob/main/extensions/claude-bridge/packages/client/README.md#footprint) for packed size, cold import time and the size of earlier releases.
