import { expect, it, vi } from "vitest";
const ipc = vi.hoisted(() => ({ emit: (..._args: unknown[]) => {} }));
vi.mock("vscode", () => ({}));
vi.mock("@kaminide/host-compat", () => ({ ipcMain: ipc }));
vi.mock("./main/tab-manager", () => ({}));
vi.mock("./main/config/store", () => ({}));
vi.mock("./main/ipc/sessions", () => ({}));
vi.mock("./main/ipc/config", () => ({}));
vi.mock("./main/ipc/tabs", () => ({}));
vi.mock("./main/ipc/skills-agents", () => ({}));
vi.mock("./main/ipc/hooks", () => ({}));
vi.mock("./main/ipc/logs", () => ({}));
vi.mock("./main/ipc/mcp", () => ({}));
vi.mock("./main/ipc/plugins", () => ({}));
vi.mock("./main/ipc/marketplaces", () => ({}));
vi.mock("./main/ipc/monitors", () => ({}));
vi.mock("./main/plugin-monitors", () => ({}));
vi.mock("./main/plugin-lsp", () => ({}));
vi.mock("./main/sync/sync-client", () => ({}));
vi.mock("./main/error-log", () => ({}));
vi.mock("./main/mcp/tools/ui-tools", () => ({}));
vi.mock("./main/notifications/toast-window", () => ({}));
vi.mock("./main/mcp/permission-manager", () => ({}));
vi.mock("./main/mcp/manager", () => ({}));
vi.mock("./main/mcp/executor", () => ({}));
vi.mock("./main/hooks/emit-bridge-event", () => ({}));
vi.mock("./main/ws/connection-manager", () => ({}));
vi.mock("./core-ipc", () => ({}));
vi.mock("./main/ipc/sync", () => ({}));
vi.mock("./incident-diagnostics", () => ({}));

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { BridgeHost } from "./bridge-host";
import { NativeSubmissions } from "./main/native-submissions";

// A KaminIDE chat panel opened or reloaded after the fact gets the latest
// state of every chat back, as a browser view does at workspace:sync: what
// it is doing, its usage, its title, MCP calls still waiting, whether it can
// take a message. Before, only the list, the transcript and the questions came
// back; "working", limits and the title stayed wrong until the next event.

type Frame = { channel: string; args: unknown[] };
let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "host-latest-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function chatHost() {
  const seen: Frame[] = [];
  const view = {
    postMessage: async (frame: Frame) => {
      seen.push(frame);
      return true;
    },
  };
  const host = Object.assign(Object.create(BridgeHost.prototype), {
    webviews: new Set([view]),
    webviewRoles: new Map([[view, "chat"]]),
    resync: {
      isHidden: () => false,
      markStale: vi.fn(),
      setVisible: () => false,
    },
    tabManager: { forgetTerminalView: vi.fn() },
    event: { sender: "sink" },
  }) as unknown as Pick<BridgeHost, "broadcast"> & {
    onMessage(msg: unknown, source: unknown): Promise<void>;
    submissions: NativeSubmissions;
  };
  host.submissions = new NativeSubmissions({
    storageDir: () => dir,
    config: () => ({
      serverUrl: "ws://synthetic.invalid",
      token: "synthetic-not-a-credential",
    }),
    publish: (channel, ...args) => host.broadcast(channel, ...args),
    entries: () => [],
    chat: (id) => id,
  });
  const reload = async () => {
    seen.length = 0;
    await host.onMessage(
      { kind: "send", channel: "jsonl:request-replay", args: [] },
      view,
    );
    for (let i = 0; i < 5; i++)
      await new Promise((resolve) => setImmediate(resolve));
  };
  return { host, seen, reload };
}

it("a reloaded chat gets back the latest activity, usage, title and waiting MCP calls", async () => {
  const f = chatHost();
  f.host.broadcast("session:activity", "tab", { state: "idle" });
  f.host.broadcast("session:activity", "tab", { state: "working" });
  f.host.broadcast("session:usage", "tab", { contextPercent: 40 });
  f.host.broadcast("session:title", "tab", "Fix the parser");
  f.host.broadcast("mcp-activity", "tab", {
    requestId: "r1",
    status: "pending",
  });
  f.host.broadcast("mcp-activity", "tab", {
    requestId: "r2",
    status: "pending",
  });
  f.host.broadcast("mcp-activity", "tab", { requestId: "r2", status: "done" });
  await f.reload();
  const of = (channel: string) =>
    f.seen
      .filter((frame) => frame.channel === channel)
      .map((frame) => frame.args);
  expect(of("session:activity")).toEqual([["tab", { state: "working" }]]);
  expect(of("session:usage")).toEqual([["tab", { contextPercent: 40 }]]);
  expect(of("session:title")).toEqual([["tab", "Fix the parser"]]);
  expect(of("mcp-activity")).toEqual([
    ["tab", { requestId: "r1", status: "pending" }],
  ]);

  f.host.broadcast("tab:closed", "tab");
  await f.reload();
  expect(
    f.seen.filter(
      (frame) =>
        frame.args[0] === "tab" && frame.channel.startsWith("session:"),
    ),
    "a closed chat has no state left",
  ).toEqual([]);
});
