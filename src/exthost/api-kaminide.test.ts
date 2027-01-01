// `kaminide.window` notices. Transient (BR-23): the explicit self-closing
// contract must reach the shell as `transientMs`, while the plain vscode path
// keeps calling the hook without options (buttons wait for a decision). Owned:
// a notice lives no longer than its owner, and owners are the extension's own.
import { describe, expect, it, vi } from "vitest"
import type { SessionsApi } from "./api/sessions.js"
import { createKaminideApi, TRANSIENT_DEFAULT_MS, type CloseMessagesHook, type ShowMessageHook } from "./api-kaminide.js"

const sessions = {} as SessionsApi

function api(extensionId = "pub.ext") {
  const show = vi.fn<ShowMessageHook>().mockResolvedValue("Open")
  const close = vi.fn<CloseMessagesHook>()
  return { show, close, k: createKaminideApi(sessions, show, close, extensionId, () => Promise.resolve(["C:\\a.txt"]), vi.fn()) }
}

describe("kaminide.window.showTransientMessage", () => {
  it("forwards the requested countdown with the buttons", async () => {
    const { show, k } = api()
    await expect(k.window.showTransientMessage("Session finished", { durationMs: 6000 }, "Open")).resolves.toBe("Open")
    expect(show).toHaveBeenCalledExactlyOnceWith("info", "Session finished", ["Open"], { transientMs: 6000 })
  })

  it("uses the default countdown and severity when none is valid", async () => {
    const { show, k } = api()
    await k.window.showTransientMessage("x", { severity: "warning", durationMs: Number.NaN })
    expect(show).toHaveBeenCalledExactlyOnceWith("warning", "x", [], { transientMs: TRANSIENT_DEFAULT_MS })
  })

  it("advertises the additive API version", () => {
    expect(api().k.version).toBe("2.7.0")
  })

  it("reads the files on the clipboard", async () => {
    await expect(api().k.window.readClipboardFiles()).resolves.toEqual(["C:\\a.txt"])
  })
})

describe("kaminide.window owned notices", () => {
  it("shows a waiting notice under the extension's own owner path", async () => {
    const { show, k } = api()
    await k.window.showOwnedMessage("Resume keeps failing", { severity: "warning", owner: "tab/t1/resume" }, "Retry")
    expect(show).toHaveBeenCalledExactlyOnceWith("warning", "Resume keeps failing", ["Retry"], { owner: "pub.ext/tab/t1/resume" })
  })

  it("keeps a requested countdown next to the owner", async () => {
    const { show, k } = api()
    await k.window.showOwnedMessage("Done", { owner: "tab/t1/finished", durationMs: 8000 }, "Open")
    expect(show).toHaveBeenCalledExactlyOnceWith("info", "Done", ["Open"], { transientMs: 8000, owner: "pub.ext/tab/t1/finished" })
  })

  it("closes only inside the calling extension's namespace", () => {
    const a = api("pub.a")
    const b = api("pub.b")
    a.k.window.closeMessages("tab/t1")
    b.k.window.closeMessages("tab/t1")
    expect(a.close).toHaveBeenCalledExactlyOnceWith("pub.a/tab/t1")
    expect(b.close).toHaveBeenCalledExactlyOnceWith("pub.b/tab/t1")
  })

  it.each(["", "tab//x", "/tab", 7])("refuses an unusable owner %j", async (owner) => {
    const { show, close, k } = api()
    await expect(k.window.showOwnedMessage("x", { owner } as never)).rejects.toThrow()
    k.window.closeMessages(owner as never)
    expect(show).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
  })
})
