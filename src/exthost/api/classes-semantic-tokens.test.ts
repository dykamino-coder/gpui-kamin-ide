import { expect, it } from "vitest"
import { Range } from "./classes-core.js"
import { SemanticTokens, SemanticTokensBuilder, SemanticTokensEdit, SemanticTokensEdits, SemanticTokensLegend } from "./classes-lang.js"
import { LanguageFeatures } from "./language-features.js"

const legend = new SemanticTokensLegend(["class", "variable"], ["readonly", "static"])

it("counts each token from the one before it", () => {
  const builder = new SemanticTokensBuilder()
  builder.push(1, 4, 3, 0)
  builder.push(1, 10, 2, 1, 3)
  builder.push(4, 2, 5, 0)
  const tokens = builder.build("v1")
  expect(tokens).toBeInstanceOf(SemanticTokens)
  expect([tokens.data, tokens.resultId]).toEqual([Uint32Array.of(1, 4, 3, 0, 0, 0, 6, 2, 1, 3, 3, 2, 5, 0, 0), "v1"])
})

it("takes tokens in any order", () => {
  const builder = new SemanticTokensBuilder()
  builder.push(4, 2, 5, 0)
  builder.push(1, 10, 2, 1)
  builder.push(1, 4, 3, 0)
  expect(builder.build().data).toEqual(Uint32Array.of(1, 4, 3, 0, 0, 0, 6, 2, 1, 0, 3, 2, 5, 0, 0))
})

it("takes ranges with the names of the legend", () => {
  const builder = new SemanticTokensBuilder(legend)
  builder.push(new Range(2, 1, 2, 4), "variable", ["static"])
  builder.push(new Range(2, 6, 2, 7), "class")
  expect(builder.build().data).toEqual(Uint32Array.of(2, 1, 3, 1, 2, 0, 5, 1, 0, 0))
})

it("refuses what the legend or the encoding does not have", () => {
  const range = new Range(0, 0, 0, 1)
  const builder = new SemanticTokensBuilder(legend)
  expect(() => { new SemanticTokensBuilder().push(range, "class") }).toThrow("Legend must be provided")
  expect(() => { builder.push(range, "macro") }).toThrow("`tokenType`")
  expect(() => { builder.push(range, "class", ["async"]) }).toThrow("`tokenModifier`")
  expect(() => { builder.push(new Range(0, 0, 1, 1), "class") }).toThrow("multiple lines")
  expect(() => { builder.push(range, 1 as unknown as string) }).toThrow("Illegal argument")
  expect(builder.build().data).toHaveLength(0)
})

it("keeps the parts of an incremental answer", () => {
  const edit = new SemanticTokensEdit(5, 10, Uint32Array.of(1))
  expect(new SemanticTokensEdits([edit], "v2")).toMatchObject({ resultId: "v2", edits: [{ start: 5, deleteCount: 10, data: Uint32Array.of(1) }] })
})

it("brings the tokens of a provider to the editor", async () => {
  const features = new LanguageFeatures()
  const provideDocumentSemanticTokens = () => {
    const builder = new SemanticTokensBuilder(legend)
    builder.push(new Range(3, 2, 3, 5), "variable")
    return builder.build()
  }
  features.registerDocumentSemanticTokensProvider("ts", { provideDocumentSemanticTokens }, legend, () => ({}) as never)
  expect((await features.provideDocumentSemanticTokens("/a.ts", "ts"))?.data.slice(0, 3)).toEqual([3, 2, 3])
})