# Claude Bridge architecture and naming

KaminIDE is not an Electron application. The shipped desktop shell is Rust/GPUI,
web content is rendered by offscreen CEF, and VSIX-compatible JavaScript runs in
the Node extension host.

Use these names in new code and reviews:

- **native GPUI shell** — the Rust/GPUI desktop application and its offscreen
  CEF renderer.
- **Node `kamin-host`** — the Node parent process started by the native shell;
  it owns host services and forks the extension-host child.
- **extension host** — the child Node process that loads VSIX-compatible
  extensions.
- **VSIX bridge host** or **client host** — `packages/host/bridge-host.ts`
  (`@kamin/bridge-host`; KaminIDE runs it through its adapter
  `extension/src/bridge-host.ts`, the browser workspace directly), which
  starts the services behind the pages, with `page-host.ts` under it for the
  pages and their frames; and the client-side handlers in the same package that
  execute files, shell, hooks, MCP, LSP, and monitors on the user's machine.
- **bridge server** — the service that owns Claude CLI PTY sessions.
- **Kamin bridge API** — the webview-to-VSIX postMessage API. New code may use
  `window.kaminBridge` / `KaminBridgeApi`.

The remaining Electron names are legacy or compatibility boundaries, not
runtime claims:

- current extension source imports `@kaminide/host-compat`, implemented by
  `packages/host/shim/host-compat.ts`;
- Electron-shaped members exposed by that facade are local VSIX adapters, not
  an Electron package dependency;
- the standalone renderer, window chrome, updater and `window.electronBridge` /
  `ElectronBridge` aliases have been removed; webviews use `KaminBridgeApi` only;
- `ElectronToServerMsg`, old `electron-store` paths, `/download/electron`, and
  migration comments describe the legacy standalone Electron client or its
  persisted data and must not be blindly renamed.

The supported entries are `chat-root`, `tools-root`, `customize-root` and the
browser workspace entry. The browser uses the same current roots as KaminIDE.
Do not infer Electron from structural names such as `BrowserWindow`, `ipcMain`,
or `webContents`: those interfaces are implemented locally by the host facade.

## Chat library display options

The chat library (`webview/src`) reads its display preferences through the
host's `getLayout()` / `setLayout(patch)` (the `layout:get` / `layout:set`
channels), the same path in KaminIDE, the browser workspace and any embedder:

- `turnSteps: 'folded' | 'expanded'` — a turn's intermediate steps (tool calls,
  their results, the model's thinking, notes between them) show as one row
  "N steps · worked T" (live while the turn runs), or as every row. Default
  `'folded'`. A turn with neither tool calls nor thinking has no steps. Questions, plan approvals, widgets, errors
  that ended the turn, compactions, visible attachments and the answer are
  never folded. Status and system lines go with the steps. The time comes from record timestamps, so reload and replay
  show the same value. Each row folds/unfolds on its own; the header button or
  Ctrl+Shift+E expands or collapses all and stores the choice. A host that
  omits the field gets the default; the page also keeps it in its storage.

## Related operational documents

- `TESTING.md` — постоянный контур проверок и классы приёмки;
- `SKILLS_SYNC.md` — контракт snapshot/reload для skills;
- `RUNTIME_RELIABILITY.md` — подтверждённые runtime-инциденты, решения и
  последовательность независимых change PR;
- `RUNTIME_EXECUTION.md` — исполняемое состояние, строгие prerequisites и
  текущая bounded пачка из задач `RUNTIME_RELIABILITY.md`;
- `PLUGIN_HARNESS.md` — границы split-host plugin runtime.
