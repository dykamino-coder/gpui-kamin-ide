// What VS Code makes of the arguments an extension gives to its classes.
import { describe, expect, it } from "vitest"
import { URI } from "vscode-uri"
import { TextEdit, WorkspaceEdit } from "./classes-core.js"
import { Location, Position, Range, Selection } from "./classes-geometry.js"
import { SymbolInformation } from "./classes-lang.js"
import { toWorkspaceSymbolDtos } from "./language-feature-dtos-nav.js"
import { toLocationDtos, toTextEditDtos } from "./language-feature-dtos.js"

const uri = URI.file("/t/a.ts")
const literal = { line: 2, character: 4 } as Position
const place = { startLine: 2, startChar: 4, endLine: 2, endChar: 4 }

describe("Location", () => {
  it("makes an empty range of a position, so a definition or a symbol at it is found", () => {
    const at = new Location(uri, new Position(2, 4))
    expect(at.range).toBeInstanceOf(Range)
    expect(at.range?.isEmpty).toBe(true)
    expect(toLocationDtos([at, new Location(uri, literal)]).map((l) => l.range)).toEqual([place, place])
    expect(toWorkspaceSymbolDtos([new SymbolInformation("a", 1, "box", at)])[0]).toMatchObject({ containerName: "box", range: place })
  })
  it("turns a range literal into a range, takes no range and refuses anything else", () => {
    const literalRange = { start: literal, end: { line: 1, character: 0 } } as Range
    expect(new Location(uri, literalRange).range).toEqual(new Range(1, 0, 2, 4))
    expect(new Location(uri).range).toBeUndefined()
    expect(() => new Location(uri, "3:1" as unknown as Range)).toThrow("Illegal argument")
  })
})

describe("SymbolInformation", () => {
  it("takes the older form with a range and an address", () => {
    const old = new SymbolInformation("a", 1, new Range(2, 4, 2, 4), uri, "box")
    expect(old.location).toEqual(new Location(uri, new Range(2, 4, 2, 4)))
    expect(toWorkspaceSymbolDtos([old])[0]).toMatchObject({ containerName: "box", range: place })
  })
})

describe("Selection and Range", () => {
  it("accept position literals", () => {
    const selection = new Selection(literal, { line: 1, character: 0 } as Position)
    expect(selection.anchor).toEqual(new Position(2, 4))
    expect(selection.isReversed).toBe(true)
    const range = new Range(0, 0, 5, 0)
    expect(range.contains(literal)).toBe(true)
    expect(range.contains({ start: literal, end: literal } as Range)).toBe(true)
    expect(range.contains({} as Range)).toBe(false)
    expect(range.with(literal)).toEqual(new Range(2, 4, 5, 0))
    expect(range.with({ end: new Position(6, 0) })).toEqual(new Range(0, 0, 6, 0))
    expect(range.with()).toBe(range)
  })
  it("refuse incomplete arguments instead of making a range of zeros", () => {
    const wrong = [[1, 2], [new Position(1, 2)], [new Position(1, 2), 3], [undefined, undefined]] as unknown as [Position, Position][]
    for (const args of wrong) {
      expect(() => new Range(...args)).toThrow("Invalid arguments")
      expect(() => new Selection(...args)).toThrow("Invalid arguments")
    }
  })
})

describe("TextEdit and WorkspaceEdit", () => {
  it("insert at a position gives an edit with an empty range", () => {
    const edit = TextEdit.insert(new Position(2, 4), "x")
    expect(edit).toBeInstanceOf(TextEdit)
    expect(TextEdit.delete(new Range(0, 0, 1, 0))).toBeInstanceOf(TextEdit)
    const all = new WorkspaceEdit()
    all.insert(uri, new Position(2, 4), "x")
    for (const range of [edit.range, all.get(uri)[0]?.range] as Range[]) expect(range.isEmpty).toBe(true)
    expect(toTextEditDtos([edit])).toEqual([{ range: place, newText: "x" }])
  })
})
