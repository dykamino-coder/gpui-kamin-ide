import { describe, expect, it } from "vitest";
import {
  endSubmission,
  isFinal,
  obsoleteSubmission,
  ReturnOnce,
  returnInto,
  type SubmissionEnd,
} from "@kamin/bridge-submissions";
import type { SubmissionUpdate } from "@kamin/bridge-submissions";

const file = (name: string) => ({ path: `/w/${name}`, name, ext: "png" });
const sent = { text: "sent text", attachments: [file("a")] };
const ends: SubmissionEnd[] = [
  { end: "delivered" },
  { end: "returned", warning: "refused", restore: sent },
  { end: "unconfirmed", warning: "lost" },
  { end: "unconfirmed", warning: "lost", retry: true, cancel: true },
  { end: "withdrawn" },
];
const open: SubmissionUpdate = {
  id: "m",
  text: "sent text",
  state: "queued",
  cancelable: true,
};

describe("the one set of submission endings", () => {
  it("ends a submission in exactly one way", () => {
    expect(endSubmission(open, ends[0]!)).toMatchObject({ committed: true });
    expect(endSubmission(open, ends[1]!)).toEqual({
      id: "m",
      text: "sent text",
      state: "cancelled",
      rejected: true,
      cancelable: false,
      retryable: false,
      actions: [],
      warning: "refused",
      restore: sent,
    });
    expect(endSubmission(open, ends[2]!)).toEqual({
      id: "m",
      text: "sent text",
      state: "uncertain",
      cancelable: false,
      actions: ["dismiss"],
      warning: "lost",
    });
    expect(endSubmission(open, ends[3]!)).toMatchObject({
      state: "uncertain",
      retryable: true,
      cancelable: true,
    });
    expect(endSubmission(open, ends[4]!)).toMatchObject({
      state: "cancelled",
      cancelable: false,
      retryable: false,
    });
    expect(endSubmission(open, ends[4]!).rejected).toBeUndefined();
  });

  it("never ends a submission whose outcome is known a second time", () => {
    for (const first of [ends[0]!, ends[1]!, ends[4]!]) {
      const ended = endSubmission(open, first);
      expect(isFinal(ended)).toBe(true);
      for (const again of ends)
        expect(
          endSubmission(ended, again),
          `${first.end} then ${again.end}`,
        ).toBe(ended);
    }
    // A late refusal or a replayed queue receipt after delivery changes nothing.
    const delivered = endSubmission(open, { end: "delivered" });
    expect(obsoleteSubmission(delivered, endSubmission(open, ends[1]!))).toBe(
      true,
    );
    expect(obsoleteSubmission(endSubmission(open, ends[1]!), open)).toBe(true);
  });

  it("lets what is only unconfirmed still be settled: delivered, returned or withdrawn, never sent by itself", () => {
    const lost = endSubmission(open, ends[3]!);
    expect(isFinal(lost)).toBe(false);
    expect(endSubmission(lost, { end: "delivered" })).toMatchObject({
      committed: true,
    });
    expect(endSubmission(lost, ends[1]!)).toMatchObject({
      rejected: true,
      retryable: false,
      restore: sent,
    });
    expect(endSubmission(lost, { end: "withdrawn" })).toMatchObject({
      state: "cancelled",
      retryable: false,
    });
  });
});

describe("a returned message meeting the draft of its owner", () => {
  const empty = { text: "", attachments: [] };
  it("goes into an empty draft whole, text and attachments", () => {
    expect(returnInto(empty, sent, undefined, false)).toEqual({
      verdict: "put",
      draft: sent,
      block: { text: "sent text", attachments: 1 },
    });
    expect(
      returnInto({ text: " \n", attachments: [] }, sent, undefined, false),
    ).toMatchObject({ verdict: "put", draft: sent });
  });

  it("never writes an unasked refusal over or into newer input", () => {
    const newer = { text: "newer text", attachments: [] };
    expect(returnInto(newer, sent, undefined, false)).toEqual({
      verdict: "keep",
    });
    expect(
      returnInto(
        { text: "", attachments: [file("new")] },
        sent,
        undefined,
        false,
      ),
    ).toEqual({ verdict: "keep" });
    // The user asks for it: it joins in front of what is there.
    expect(returnInto(newer, sent, undefined, true)).toMatchObject({
      verdict: "put",
      draft: { text: "sent text\nnewer text", attachments: [file("a")] },
    });
  });

  it("adds a following refusal after earlier ones only while nobody edited them", () => {
    const first = returnInto(empty, sent, undefined, false);
    if (first.verdict !== "put") throw new Error("expected put");
    const second = { text: "second", attachments: [file("b")] };
    expect(returnInto(first.draft, second, first.block, false)).toMatchObject({
      verdict: "put",
      draft: { text: "sent text\nsecond", attachments: [file("a"), file("b")] },
    });
    expect(
      returnInto(
        { ...first.draft, text: "sent text, edited" },
        second,
        first.block,
        false,
      ),
    ).toEqual({ verdict: "keep" });
  });

  it("writes nothing when the draft already holds exactly the message", () => {
    expect(
      returnInto(
        sent,
        { text: "sent text", attachments: [file("a")] },
        undefined,
        false,
      ),
    ).toEqual({ verdict: "held" });
  });

  it("applies each return once per draft owner until that owner is gone", () => {
    const once = new ReturnOnce(2);
    expect([
      once.take("chat", "m1"),
      once.take("chat", "m1"),
      once.take("other", "m1"),
    ]).toEqual([true, false, true]);
    once.forget("chat");
    expect([once.take("chat", "m1"), once.take("other", "m1")]).toEqual([
      true,
      false,
    ]);
    // Bounded: the oldest is forgotten first.
    expect([once.take("chat", "m2"), once.take("other", "m1")]).toEqual([
      true,
      true,
    ]);
  });
});
