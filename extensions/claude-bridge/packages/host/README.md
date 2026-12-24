# @kamin/bridge-host

The host side of a Bridge application: it keeps the chats, runs the tools the
model asks for on this machine, stores drafts and settings, and feeds the pages
that show all of it. KaminIDE's Bridge extension and the browser workspace are
the two applications built on it. It runs in Node only.

Use it when you build an application with its own windows and its own machine
access. To talk to a Bridge server from your own code without these parts, take
[`@kamin/bridge-client`](../client/README.md) instead.

The package is source, resolved by name inside this repository
(tsconfig `paths` and bundler aliases). It is not published. What it needs from
npm, and the `vscode` environment, comes from the application: see
`peerDependencies` in `package.json`.

## Example

One host, one page. The page sends the frames `packages/contracts/workspace-protocol.ts`
describes and gets replies and events back.

```ts
import type { ExtensionContext, Webview } from 'vscode'
import { BridgeHost } from '@kamin/bridge-host/bridge-host'

type Frame = { kind: string; [field: string]: unknown }

export function startHost(storage: string, version: string, show: (frame: Frame) => void) {
  const host = new BridgeHost(
    { globalStorageUri: { fsPath: storage }, extension: { packageJSON: { version } } } as ExtensionContext,
    { hostTraits: { place: 'the build machine', preview: false } },
  )
  let receive: (frame: Frame) => void = () => {}
  const page = {
    postMessage: async (frame: Frame) => { show(frame); return true },
    onDidReceiveMessage(listener: typeof receive) { receive = listener; return { dispose() {} } },
  } as unknown as Webview
  const attached = host.attach(page)
  host.setWebviewVisible(page, true)
  return {
    config: host.getConfigStore(),
    send: (frame: Frame) => { receive(frame) },
    stop() { attached.dispose(); host.dispose() },
  }
}
```

`send({ kind: 'invoke', generation: 'load-1', id: 1, channel: 'get-version', args: [] })`
brings a reply with the same `id` to `show`. `generation` is any text that differs
for every load of the page, and `id` grows from 1 within it. A page built for a
browser gets both from `packages/browser-client`. `readme-example.test.ts` runs
exactly this code in CI.

Handlers and registries are process-wide: create one `BridgeHost` per process.
Full embedders to read: `extension/src/index.ts` (KaminIDE) and
`workspace/src/runtime.ts` (browser workspace, with its `vscode` environment in
`workspace/src/environment.ts`).

## What to import

| Entry | What it is for |
|---|---|
| `bridge-host` | The host itself: pages, their frames, chats, settings |
| `catch-up` | What a page that missed frames gets back |
| `submission-state` | Delivery state of messages kept by the application's storage |
| `session-activation` | Shows the session a tab belongs to |
| `displayed-tab` | Which chat the page really shows |
| `shared/types` | Session and settings types with the host's own fields |
| `shim/host-compat` | `ipcMain`: adds the application's own channels |
| `main/tab-manager` | The open chats |
| `main/ws/kaminide-tab` | One chat's connection with this host's tools |
| `main/conversation-delete` | Deletes a conversation everywhere |
| `main/host-generation` | Tells a restarted host process from the first one |
| `main/ipc/drafts` | Drafts by chat |
| `main/mcp/host-declaration` | What this machine offers to the server |
| `main/mcp/manager` | External MCP servers |
| `main/mcp/tools/shell-output` | Files with long command output, and their cleanup |
| `main/mcp/tools/shell-prewarm` | Prepares and ends the shell tools |
| `main/notifications/toast-window` | How the application shows notices |
| `main/notifications/owned-notices` | Notices that close with their chat |
| `main/utils/file-read-cache` | Cache of files the tools have read |
| `atomic-state` | Files written whole or not at all |
| `bounded-file` | Reads a file up to a size, never a pipe |
| `file-access` | Checks a path a page asks for |
| `attachments` | Attachment files and their names |
| `hook-process` | Runs one hook command |
| `process-tree` | Ends a process and everything it started |
| `pty-sessions` | Terminals shared by both hosts |
| `shells` | The shells of this machine |
| `sync-namespace` | Folder and name of a user's synchronized settings |
| `workspace-credentials` | Identity of a workspace, and hiding its token in text |

Every other entry in `package.json` is internal. Tests of the applications use
them, and they change without notice.
