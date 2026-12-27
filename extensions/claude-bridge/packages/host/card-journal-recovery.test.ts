import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
vi.mock("vscode", () => ({}));
vi.mock("@kaminide/host-compat", () => ({
  ipcMain: { emit() {}, hasHandler: () => true },
}));
import { submitCard } from "./chat-questions";
import { NativeSubmissions } from "./main/native-submissions";
import { WorkspaceSubmissionState } from "./submission-state";

it("a restored answer waits for the native journal to become readable before dismissing its card", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-recovery-"));
  const tabs = {
    getConnection: () => ({ getConversationId: () => "chat" }),
  } as never;
  const accepted = vi.fn();
  const send = vi.fn(() => true);
  const ledger = new NativeSubmissions({
    chat: () => "chat",
    config: () => ({ serverUrl: "ws://synthetic.invalid" }),
    storageDir: () => dir,
    publish() {},
    entries: () => [],
    delivery: {
      target: () => ({
        engine: "original",
        cwd: "/work",
        conversation: "chat",
        session: undefined,
      }),
      send,
      wake: vi.fn(),
      restore: vi.fn(() => true),
      rescue: () => "other",
      steer: vi.fn(),
    },
  });
  const read = vi
    .spyOn(WorkspaceSubmissionState.prototype, "load")
    .mockImplementation(() => {
      throw new Error("journal unavailable");
    });
  const answer = () =>
    submitCard(tabs, ledger, "tab", "blue", "ask-old", accepted);
  try {
    expect(await answer()).toBe(false);
    expect(read).toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    expect(ledger.snapshot({ receipts: "tab" })).toHaveLength(0);
    read.mockRestore();
    expect(await answer()).toBe(true);
    expect(await answer()).toBe(true);
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(ledger.snapshot({ receipts: "tab" })).toHaveLength(1);
    expect(send).not.toHaveBeenCalled();
  } finally {
    read.mockRestore();
    await ledger.flush();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
