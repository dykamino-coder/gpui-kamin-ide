// Kinds and lenses answer as in VS Code.
import { describe, expect, it } from "vitest"
import { CodeActionKind, CodeLens } from "./classes-lang.js"

describe("CodeActionKind", () => {
  const { Empty, QuickFix, Refactor, RefactorExtract } = CodeActionKind
  it("intersects in both directions and contains in one", () => {
    // `context.only` is often the narrow kind and the extension offers the wide one.
    expect(RefactorExtract.intersects(Refactor)).toBe(true)
    expect(Refactor.intersects(RefactorExtract)).toBe(true)
    expect(Refactor.contains(RefactorExtract)).toBe(true)
    expect(RefactorExtract.contains(Refactor)).toBe(false)
    expect(QuickFix.intersects(Refactor)).toBe(false)
    expect(Refactor.contains(new CodeActionKind("refactoring"))).toBe(false)
  })
  it("the empty kind holds every kind and adds no dot", () => {
    expect(Empty.contains(QuickFix)).toBe(true)
    expect(QuickFix.intersects(Empty)).toBe(true)
    expect(Empty.append("mine").value).toBe("mine")
    expect(QuickFix.append("mine").value).toBe("quickfix.mine")
  })
})

it("a lens is resolved once it has a command", () => {
  const lens = new CodeLens({})
  expect(lens.isResolved).toBe(false)
  lens.command = { command: "a", title: "A" }
  expect(lens.isResolved).toBe(true)
})
