import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { GlobOutput, GLOB_BYTES } from "@kamin/bridge-host/main/mcp/tools/glob-output";
import { globQuery, listGlob } from "@kamin/bridge-host/main/mcp/tools/glob-tool";
import { globSearch } from "./file-system";
import { warmSearch } from "@kamin/bridge-host/main/mcp/tools/warm-search";
import * as local from "@kamin/bridge-host/main/mcp/tools/local-search/local-glob";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));
vi.mock("@kamin/bridge-host/main/mcp/tools/ripgrep-path", () => ({ ripgrepPath: async () => "rg" }));
vi.mock("@kamin/bridge-host/main/mcp/user-deny-rules", () => ({
  userReadDenyFilter: () => (file: string) => file.includes("private"),
}));

const query = globQuery("**/*", process.cwd());
function worker(text: string, truncated = false) {
  vi.spyOn(local, "localGlobFiles").mockReturnValue(null);
  return vi.spyOn(warmSearch(), "run").mockResolvedValue({
    stdout: Buffer.from(text),
    code: 0,
    stderr: "",
    timedOut: false,
    truncated,
  });
}
afterEach(() => {
  vi.restoreAllMocks();
  spawn.mockReset();
  vi.useRealTimers();
});

it("does not walk a completed local listing twice at the exact limit", async () => {
  const run = worker("wrong\0");
  vi.mocked(local.localGlobFiles).mockReturnValue(["only"]);
  expect(await listGlob(query, 1)).toEqual({ files: ["only"], capped: false });
  expect(run).not.toHaveBeenCalled();
});

it("drops a clipped path and sets both worker bounds", async () => {
  const run = worker("тест.ts\0incompl", true);
  expect(await listGlob(query, 2)).toEqual({
    files: ["тест.ts"],
    capped: true,
  });
  expect(run.mock.calls[0]![1].maxBytes).toBeGreaterThan(0);
});

it("distinguishes an exact worker page from an overflow", async () => {
  worker("one\0two\0");
  expect((await listGlob(query, 2)).capped).toBe(false);
  expect(await listGlob(query, 1)).toEqual({ files: ["one"], capped: true });
});

it("warns of incomplete output without disclosing denied names or counts", async () => {
  worker("private.txt\0", true);
  const result = await globSearch({ pattern: "**/*", path: process.cwd() });
  expect(result.content[0]?.text).toMatch(/incomplete/i);
  expect(result.content[0]?.text).not.toMatch(/private|50000/);
});

it("discards empty records and retains literal POSIX backslashes across arbitrary chunks", () => {
  const name = "тест\\foo.ts";
  const expected = process.platform === "win32" ? "тест/foo.ts" : name;
  const bytes = Buffer.from("\0" + name + "\0\0next\0");
  for (let split = 1; split < bytes.length; split++) {
    const out = new GlobOutput(2);
    out.append(Buffer.from(bytes.subarray(0, split)));
    out.append(Buffer.from(bytes.subarray(split)));
    expect(out.result()).toEqual({ files: [expected, "next"], capped: false });
  }
});

it("does not decode an incomplete record at the byte cap", () => {
  const out = new GlobOutput(2);
  out.append(Buffer.from("one\0"));
  const block = Buffer.alloc(65536, 65);
  for (let n = 0; n < GLOB_BYTES; n += block.length) out.append(block);
  expect(out.result()).toEqual({ files: ["one"], capped: true });
});

function childProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit("close", null));
      return true;
    }),
  });
  worker("").mockResolvedValue(null);
  spawn.mockReturnValue(child);
  return child;
}

it("stops a silent rg listing even when the caller has no deadline", async () => {
  vi.useFakeTimers();
  const child = childProcess();
  const result = listGlob(query);
  const checked = expect(result).rejects.toThrow("Glob search timed out");
  await vi.advanceTimersByTimeAsync(540001);
  expect(child.kill).toHaveBeenCalledWith("SIGKILL");
  await checked;
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps complete split UTF-8 paths and closes the timer on exit", async () => {
  vi.useFakeTimers();
  const child = childProcess();
  const result = listGlob(query, 2);
  await vi.advanceTimersByTimeAsync(0);
  const bytes = Buffer.from("я.ts\0two\0");
  child.stdout.emit("data", bytes.subarray(0, 1));
  child.stdout.emit("data", bytes.subarray(1));
  child.emit("close", 0);
  expect(await result).toEqual({ files: ["я.ts", "two"], capped: false });
  expect(vi.getTimerCount()).toBe(0);
});
