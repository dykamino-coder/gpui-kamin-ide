import { transcriptFrame } from "../host/transcript-frames.js";
import { expect, it, vi } from "vitest";
import { appendStreamingText } from "../session/streaming-delta.js";

it.each(["text", "thinking", "plain"] as const)(
  "requires the exact previous %s length",
  (type) => {
    const kind = type === "thinking" ? "thinking" : "text";
    const entry = {
      __streaming: true,
      message: {
        id: "a",
        content: type === "plain" ? "А🙂" : [{ type, [kind]: "А🙂" }],
      },
    };
    const append = (offset: number) =>
      appendStreamingText(entry, {
        msgId: "a",
        blockIdx: 0,
        appendText: "!",
        kind,
        offset,
      });
    expect(append(5)).toBe(false);
    expect(append(3)).toBe(true);
    expect(append(3)).toBe(false);
    expect(append(4)).toBe(true);
  },
);

it("forwards the offset to both the host cache and the visible page", () => {
  const send = vi.fn();
  const append = vi.fn();
  const delta = {
    msgId: "m",
    blockIdx: 0,
    appendText: "z",
    kind: "text" as const,
    offset: 8,
  };
  const frame = { type: "streaming:delta" as const, sessionId: "s", ...delta };
  transcriptFrame(frame, {
    tabId: "tab",
    window: { webContents: { send } },
    streams: { append },
  } as never);
  expect(append).toHaveBeenCalledWith(frame, false);
  expect(send).toHaveBeenCalledWith("streaming-delta", "tab", delta);
});
