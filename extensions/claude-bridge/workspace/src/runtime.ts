import fs from "node:fs";
import path from "node:path";
import type { ExtensionContext, Webview } from "vscode";
import { BridgeHost } from "../../extension/src/bridge-host";
import { ipcMain } from "../../extension/src/shim/host-compat";
import { ConnectionManager } from "../../extension/src/main/ws/connection-manager";
import {
  configureEnvironment,
  withEnvironment,
  type WorkspaceEnvironment,
} from "./environment.js";
import type {
  ClientFrame,
  ClientView,
  HostAttachment,
  HostFrame,
  WorkspaceBackend,
} from "./protocol.js";
import { WorkspacePresentation } from "./presentation.js";
import {
  WORKSPACE_HOST_PLACE,
  projectDirectory,
  workspaceSessionInstructions,
} from "./session-context.js";
import { WorkspaceSessionState } from "./session-state.js";
import { WorkspaceDrafts } from "./draft-state.js";
import { WorkspaceRefusalRestores } from "./refusal-restores.js";
import { WorkspaceSubmissionState } from "./submission-state.js";
import { isAgentEngine } from "../../extension/src/shared/types.js";
import { entryFrames, ViewOutbox } from "./view-outbox.js";

export interface SharedBackendOptions {
  root: string;
  storage: string;
  serverUrl: string;
  token: string;
  version: string;
  environment: WorkspaceEnvironment;
}

let started = false;

/** Shared handlers have process-wide registries: exactly one runtime per process. */
export function createSharedBackend(
  options: SharedBackendOptions,
): WorkspaceBackend & { dispose(): void } {
  if (started)
    throw new Error(
      "A shared workspace runtime has already been created in this process",
    );
  if (!options.token)
    throw new Error("A configured workspace token is required");
  const upstream = new URL(options.serverUrl);
  if (
    !["ws:", "wss:", "http:", "https:"].includes(upstream.protocol) ||
    upstream.username ||
    upstream.password ||
    upstream.search ||
    upstream.hash ||
    !["/", "/ws/session", ""].includes(upstream.pathname)
  ) {
    throw new Error("Expected a bridge server origin or /ws/session URL");
  }
  const root = fs.realpathSync(options.root);
  const storage = path.resolve(options.storage);
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 });
  const submissionState = new WorkspaceSubmissionState(
    storage,
    root,
    options.serverUrl,
    options.token,
  );
  // Validate before starting any shared sessions; corruption must not discard
  // duplicate protection and allow ambiguous delivery to execute again.
  submissionState.load();
  // Shared handlers also use process.cwd() outside a tab context. This process
  // belongs to one workspace, so give those handlers the same local machine.
  process.chdir(root);
  configureEnvironment(root, options.environment);
  started = true;
  const host = new BridgeHost(
    {
      globalStorageUri: { fsPath: storage },
      extension: { packageJSON: { version: options.version } },
    } as ExtensionContext,
    {
      persistConnectionToken: false,
      sessionInstructions: (cwd) => workspaceSessionInstructions(cwd || root),
      hostTraits: {
        place: WORKSPACE_HOST_PLACE,
        preview: Boolean(options.environment.preview),
      },
      // This runtime keeps the delivery state of messages (presentation.ts).
      embedderPresentation: true,
    },
  );
  // The browser workspace has no active editor. Match the native snapshot
  // contract instead of reporting a missing handler during composer startup.
  ipcMain.handle("get-editor-selection", () => null);
  const config = host.getConfigStore();
  config.set({
    ...config.get(),
    serverUrl: options.serverUrl,
    token: options.token,
    cwd: root,
  });
  let disposed = false;
  let restoring = true;
  const manager = host.getTabManager();
  const sessionState = new WorkspaceSessionState(
    storage,
    root,
    options.serverUrl,
    options.token,
  );
  const drafts = new WorkspaceDrafts(
    storage,
    root,
    options.serverUrl,
    options.token,
  );
  function persistSessions(): void {
    if (disposed || restoring) return;
    try {
      sessionState.save(manager.listTabs(), manager.getActiveTabId());
    } catch (error) {
      console.warn(
        "Could not persist workspace session state:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  // A permission choice, including one a restored chat migrates to, is saved
  // when it is made, as the desktop saves it into its session metadata.
  const priorPermissionHook = ConnectionManager.onWorkspacePermission;
  ConnectionManager.onWorkspacePermission = (tabId, mode) => {
    priorPermissionHook?.(tabId, mode);
    persistSessions();
  };
  // A refused message goes back into its tab's stored draft here, whether or
  // not the page that sent it still exists.
  const refusals = new WorkspaceRefusalRestores(
    drafts,
    (tabId, id) => manager.getConnection(tabId)?.claimRestores([id])[0]?.draft,
    (tabId, state) => host.broadcast("workspace:draft:state", tabId, state),
  );
  const attachments = new Set<HostAttachment>();
  const presentation = new WorkspacePresentation(
    (channel, ...args) => host.broadcast(channel, ...args),
    (tabId) =>
      host.getTabManager().getConnection(tabId)?.getViewSnapshot().entries ??
      [],
    submissionState,
  );
  // This observer belongs to the process, not to a browser socket. Keep prompt,
  // activity and receipt state while no browser exists. Large history stays in
  // the shared connection caches and disk mirror.
  const observer = {
    postMessage(frame: HostFrame) {
      presentation.observe(frame);
      refusals.observe(frame);
      if (
        frame.channel === "tab:list-changed" ||
        frame.channel === "tab:switched"
      )
        persistSessions();
      if (frame.channel === "tab:list-changed" && !restoring) {
        try {
          drafts.prune(manager.listTabs().map((tab) => tab.id));
        } catch {
          console.warn("Could not prune closed workspace drafts");
        }
      }
      return Promise.resolve(true);
    },
    onDidReceiveMessage() {
      return { dispose() {} };
    },
  } as unknown as Webview;
  const observation = host.attach(observer);
  host.setWebviewVisible(observer, true);
  const saved = sessionState.load();
  for (const tab of saved.tabs) {
    try {
      const engine = tab.engine;
      if (engine !== undefined && !isAgentEngine(engine))
        throw new Error("Unavailable session engine");
      const connection = {
        ...config.get(),
        cwd: projectDirectory(root, tab.cwd),
        ...(engine ? { engine } : {}),
        ...(tab.model ? { model: tab.model } : {}),
        ...(tab.effort ? { effort: tab.effort } : {}),
      };
      const creation = {
        background: true,
        restored: tab,
        workspacePermission: tab.workspacePermission,
        permissionSelection: tab.permissionSelection,
      };
      if (tab.conversationId)
        manager.resumeSession(
          {
            ...connection,
            conversationId: tab.conversationId,
            sessionLabel: tab.sessionTitle,
          },
          creation,
        );
      else manager.createTab(connection, creation);
    } catch (error) {
      sessionState.recordSkippedSession(
        tab.id,
        error instanceof Error ? error.message : String(error),
      );
    }
  }
  presentation.restore(new Set(manager.listTabs().map((tab) => tab.id)));
  const active =
    saved.active && manager.getTab(saved.active)
      ? saved.active
      : manager.listTabs()[0]?.id;
  if (active) manager.switchTab(active);
  restoring = false;
  // A restored chat whose saved permissions were migrated (an old Antigravity
  // chat's automatic 'ask') is saved now, so the reset and its notice happen
  // once, not at every start.
  const savedSelection = new Map(
    saved.tabs.map((tab) => [
      tab.id,
      JSON.stringify(tab.permissionSelection ?? null),
    ]),
  );
  if (
    manager
      .listTabs()
      .some(
        (tab) =>
          savedSelection.has(tab.id) &&
          savedSelection.get(tab.id) !==
            JSON.stringify(tab.permissionSelection ?? null),
      )
  )
    persistSessions();

  // The shared core exposes desktop server administration helpers with arbitrary
  // HTTP destinations. Keep them closed until the browser's pinned proxy exists.
  const blocked = new Set([
    "bridge:create-token",
    "bridge:server-version",
    "bridge:server-fetch",
  ]);
  function pinned(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw new Error("Expected connection config");
    return {
      ...value,
      serverUrl: options.serverUrl,
      token: options.token,
      cwd: projectDirectory(root, (value as { cwd?: unknown }).cwd),
    };
  }
  function redact(value: unknown): unknown {
    if (typeof value === "string")
      return value.split(options.token).join("[workspace credential]");
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, redact(v)]),
      );
    return value;
  }
  function attach(view: ClientView): HostAttachment {
    if (disposed) throw new Error("Workspace runtime is closed");
    let listener: ((frame: ClientFrame) => unknown) | undefined;
    let detached = false;
    // Paced and ordered: a snapshot is built frame by frame as the socket takes
    // it, so a large or slow view no longer overflows the transport buffer.
    const outbox = new ViewOutbox((frame) =>
      detached
        ? Promise.resolve(false)
        : view.postMessage(redact(frame) as HostFrame),
    );
    const webview = {
      postMessage: (frame: HostFrame) => outbox.post(frame),
      onDidReceiveMessage(callback: (frame: ClientFrame) => unknown) {
        listener = callback;
        return {
          dispose() {
            listener = undefined;
          },
        };
      },
    } as unknown as Webview;
    const subscription = host.attach(webview);
    host.setWebviewVisible(webview, true);
    function snapshot(tabId?: string, full = false): void {
      const manager = host.getTabManager();
      const tabs = manager.listTabs();
      const active = manager.getActiveTabId();
      const id = tabId || active;
      // Capture everything now (no await): later live events queue behind this
      // snapshot and cannot overtake it. Frames are built as the view takes them.
      const state = id
        ? manager.getConnection(id)?.getViewSnapshot()
        : undefined;
      const presented = full ? presentation.snapshot() : [];
      const event = (channel: string, ...args: unknown[]): HostFrame => ({
        kind: "event",
        channel,
        args,
      });
      outbox.stream(
        (function* () {
          if (full) {
            yield event(
              "workspace:snapshot-start",
              tabs,
              active,
              sessionState.recovery,
            );
            yield event("tab:list-changed", tabs);
          }
          if (id) {
            yield event("jsonl-status", id, {
              status: "watching",
              replayComplete: false,
            });
            yield* entryFrames(state?.entries ?? [], (slice) =>
              event("jsonl-entries", id, slice),
            );
            for (const slot of state?.subagents ?? []) {
              yield* entryFrames(slot.entries, (slice) =>
                event(
                  "jsonl-subagent-entries",
                  id,
                  slot.agentName,
                  slice,
                  slot.agentId,
                ),
              );
            }
            if (state?.boundaries)
              yield event("jsonl:boundaries-result", id, state.boundaries);
            yield event(
              "jsonl-status",
              id,
              state?.status ?? {
                status: "watching",
                replayComplete: true,
                unknownTab: true,
              },
            );
            if (state?.streaming)
              yield event("streaming-entry", id, state.streaming);
          }
          if (full) {
            yield* presented;
            yield event("workspace:snapshot-end");
          }
        })(),
      );
    }
    const attachment: HostAttachment = {
      async receive(frame) {
        if (disposed || detached) throw new Error("Workspace view is closed");
        if (
          frame.kind === "invoke-diagnostic" ||
          frame.kind === "invoke-release" ||
          frame.kind === "invoke-human-wait"
        ) {
          await listener?.(frame);
          return;
        }
        try {
          if (frame.kind === "send" && frame.channel === "workspace:sync") {
            snapshot(undefined, true);
            return;
          }
          if (
            frame.kind === "invoke" &&
            (frame.channel === "workspace:draft:get" ||
              frame.channel === "workspace:draft:update")
          ) {
            const id = frame.args[0];
            if (typeof id !== "string" || !manager.getTab(id))
              throw new Error("Unknown draft session");
            const result =
              frame.channel === "workspace:draft:get"
                ? drafts.get(id)
                : drafts.update(id, frame.args[1], frame.args[2]);
            if ("accepted" in result && result.accepted)
              host.broadcast("workspace:draft:state", id, result.state);
            await webview.postMessage({
              kind: "invoke-reply",
              id: frame.id,
              generation: frame.generation,
              ok: true,
              result,
            });
            return;
          }
          if (
            frame.kind === "send" &&
            frame.channel === "jsonl:request-replay"
          ) {
            snapshot(
              typeof frame.args[0] === "string" ? frame.args[0] : undefined,
            );
            return;
          }
          if (
            frame.kind === "invoke" &&
            frame.channel === "workspace:queue-dismiss"
          ) {
            if (
              typeof frame.args[0] !== "string" ||
              !manager.getConnection(frame.args[0])
            )
              throw new Error("Unknown queue session");
            presentation.accept(frame);
            await webview.postMessage({
              kind: "invoke-reply",
              id: frame.id,
              generation: frame.generation,
              ok: true,
            });
            return;
          }
          if (blocked.has(frame.channel))
            throw new Error(`Browser adapter is pending for ${frame.channel}`);
          if (frame.kind === "invoke" && !ipcMain.hasHandler(frame.channel))
            throw Object.assign(
              new Error(`Unsupported workspace invoke: ${frame.channel}`),
              { code: "UNSUPPORTED_CHANNEL" },
            );
          if (
            frame.kind === "send" &&
            ipcMain.listenerCount(frame.channel) === 0
          )
            throw new Error(`Unsupported workspace send: ${frame.channel}`);
          const args = [...frame.args];
          if (
            ["set-config", "connect", "tab:create", "session:resume"].includes(
              frame.channel,
            )
          )
            args[0] = pinned(args[0]);
          if (
            frame.channel === "pty-submit-text" &&
            !host.getTabManager().getConnection(String(args[0]))
          )
            throw new Error("Unknown submission session");
          if (!presentation.accept(frame)) return;
          await withEnvironment(options.environment, () =>
            listener?.({ ...frame, args }),
          );
          if (frame.channel === "disconnect") {
            presentation.forgetSessions();
            persistSessions();
          }
        } catch (error) {
          if (frame.kind !== "invoke") throw error;
          await webview.postMessage({
            kind: "invoke-reply",
            id: frame.id,
            generation: frame.generation,
            ok: false,
            error:
              error instanceof Error
                ? error.message
                : "Workspace dispatch failed",
            errorCode: (error as { code?: string } | null)?.code,
          });
        }
      },
      dispose() {
        if (detached) return;
        detached = true;
        outbox.close();
        subscription.dispose();
        attachments.delete(attachment);
      },
    };
    attachments.add(attachment);
    return attachment;
  }
  return {
    attach,
    dispose() {
      if (disposed) return;
      disposed = true;
      ConnectionManager.onWorkspacePermission = priorPermissionHook;
      for (const attachment of [...attachments]) attachment.dispose();
      observation.dispose();
      host.dispose();
      presentation.flush();
    },
  };
}
