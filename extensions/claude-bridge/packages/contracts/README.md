# @kamin/bridge-contracts

What the parts of Bridge must agree on: the types of the messages they exchange,
the limits both sides keep, and the few calculations that have to give the same
answer in the server, the client and the pages, such as the cost of a chat.

Put something here when at least two applications need it and a difference between
them would be a defect. Code of one application stays in that application. The
modules run in Node and in a browser: they use no Node module.

The package is source, resolved by name inside this repository
(tsconfig `paths` and bundler aliases). It is not published. An application
outside the repository takes [`@kamin/bridge-client`](../client/README.md),
whose build already holds the parts of this package that it needs.

## Example

The cost of a chat from its journal, as the server and the page count it:

```ts
import { ConversationCost, type CostEntry } from '@kamin/bridge-contracts/conversation-cost'

export function costOf(journal: string) {
  const cost = new ConversationCost(() => 'anthropic')
  for (const line of journal.split('\n')) if (line) cost.accept(JSON.parse(line) as CostEntry)
  return cost.totals()
}
```

`test/readme.test.ts` runs exactly this code in CI.

## Entries

Import an entry by its name, for example `@kamin/bridge-contracts/commands`.
Files that are not listed are internal.

| About | Entries |
|---|---|
| Chat journal: rows, parts, roles, history | `attachment-formats`, `conversation-messages`, `conversation-records`, `history-range`, `jsonl-types`, `message-parts`, `streaming-delta`, `task-history-index`, `task-notification`, `tool-usage-index`, `transcript-roles` |
| Agents, their tasks and todo lists | `agent-events`, `agent-info`, `collaboration`, `plan-approval`, `todo-view`, `todos`, `turn-retry` |
| Engines: what each can do, and its models | `agent-preferences`, `claude-models`, `component-limits`, `engine-account`, `engine-account-snapshot`, `engine-capabilities`, `engine-icons`, `engine-switch-timing`, `engine-types`, `model-id`, `plugin-compatibility`, `sync-types`, `types` |
| Usage, prices and cost | `anthropic-pricing`, `auto-compact`, `context-occupancy`, `conversation-cost`, `cost-window`, `engine-accounting`, `engine-cost-projection`, `engine-observations`, `engine-pricing`, `engine-spend`, `gemini-pricing`, `legacy-usage`, `openai-pricing`, `plan-usage`, `session-usage`, `statusline` |
| Frames between client and server | `client-frame-reader`, `client-frames`, `client-frames-transfer`, `http-routes`, `mcp-protocol`, `server-unreachable`, `session-create-message`, `tls-trust`, `transport-failure`, `wire-versions` |
| Tools the client runs | `call-end`, `client-tools`, `file-tool-contract`, `mcp-report`, `mcp-revisions`, `mcp-timing`, `mcp-tools`, `mcp-tools-plan`, `mcp-tools-shell`, `permission-policy`, `shell-limits`, `tool-guide` |
| Hooks | `api-hooks`, `hook-decision`, `hook-events`, `hook-operations` |
| Pages and their host: channels, events, limits | `api-app`, `api-prompts`, `browser-file-limits`, `chat-preview`, `file-panel-state`, `invoke-policy`, `page-channels`, `page-events`, `renderer-sample`, `socket-limits`, `tab-types`, `terminal-colors`, `typed-keys`, `workspace-draft`, `workspace-protocol`, `workspace-shell` |
| Commands and menus of a chat | `antigravity-chat-commands`, `attention`, `bridge-prompt-commands`, `chat-menu`, `claude-chat-commands`, `codex-chat-commands`, `commands`, `session-commands`, `session-menu`, `session-settings`, `skill-item` |
| Bringing things from other programs | `extension-source` |
| Import and plugin approval dialogs | `program-question` |
| Plugins | `plugin-contents`, `plugin-manifest` |
| Plugins, skills, agents, commands and connectors as one list | `extension-item` |
| What the person sees before an agent changes one of them | `extension-review` |
| Dashboard | `chat-disk`, `dashboard-engines`, `dashboard-wire` |
| Files, logs and small parts | `bridge-log`, `circular-buffer`, `download-mirror`, `error-text`, `escape-regex`, `folder-transfer`, `is-record`, `keep-latest`, `monitor-log`, `number-format`, `voice`, `within` |

## Changing one

- The server and the client are released apart, so a newer side meets an older
  one. Add optional fields. Never change what an existing field means.
- What both sides must know before they can talk at all has a number in
  `wire-versions`.
- Add a new entry to `exports` in `package.json` and to the table above. A test
  compares the two.
