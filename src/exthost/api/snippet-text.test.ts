// Snippets without jumping: the text with its defaults, and the first stop.
import { expect, it } from "vitest"
import { plainSnippet, snippetInPlace, stopAfterEdits } from "./snippet-text.js"

it.each([
  ["plain", "plain", [5, 5]],
  ["for (${1:item} of ${2:list}) {\n\t$0\n}", "for (item of list) {\n\t\n}", [5, 9]],
  ["log($1)$0", "log()", [4, 4]],
  ["${1|one,two|}!", "one!", [0, 3]],
  ["a ${1:b ${2:c}} d", "a b c d", [2, 5]],
  ["\\$5 \\} $", "$5 } $", [6, 6]],
  ["for ($1; ${1:i} < $2; $1++)", "for (i; i < ; i++)", [5, 6]],
  ["$1px ${2:wide}", "px wide", [0, 0]],
  ["${1|a\\,b,c|}", "a,b", [0, 3]],
  ["$name ${other}", "name other", [10, 10]],
  ["$constructor", "constructor", [11, 11]],
  ["${CLIPBOARD:nothing}", "nothing", [7, 7]],
])("%s", (source, text, stop) => {
  expect(plainSnippet(source)).toEqual({ text, stop })
})

it("keeps the indent of the line it is put on", () => {
  expect(plainSnippet("{\n$1\n}", "  ")).toEqual({ text: "{\n  \n  }", stop: [4, 4] })
})

it.each([
  ["$CLIPBOARD", "CLIPBOARD"],
  ["${CLIPBOARD}", "CLIPBOARD"],
  ["${TM_FILENAME/(.*)/${1:/upcase}/}", "TM_FILENAME"],
  ["${1/x/y/}", "1"],
])("says what it cannot write of %s", (source, name) => {
  expect(() => plainSnippet(source)).toThrow(name)
})

it("knows the file, the line and what the snippet replaces", () => {
  const file = { path: "/work/src/main.rs", content: "a\r\n  let b;\r\nc", folder: null }
  const put = (source: string, endLine = 1, endChar = 7) =>
    snippetInPlace(source, file, { startLine: 1, startChar: 2, endLine, endChar }).text
  expect(put("try {\n\t$TM_SELECTED_TEXT\n}")).toBe("try {\n  \tlet b\n  }")
  expect(put("${TM_SELECTED_TEXT:none}", 2, 1)).toBe("let b;\nc")
  expect(put("${TM_SELECTED_TEXT:none}", 1, 2)).toBe("none")
  expect(put("$TM_FILENAME_BASE:$TM_LINE_NUMBER:$TM_DIRECTORY_BASE")).toBe("main:2:src")
  expect(snippetInPlace("{\n}", file, { startLine: 1, startChar: 2, endLine: 1, endChar: 2 }, true).text).toBe("{\n}")
})

it("finds the stop after the edits that stand before it", () => {
  const at = (startLine: number, startChar: number, endLine: number, endChar: number, text: string) =>
    ({ range: { startLine, startChar, endLine, endChar }, text })
  const place = (line: number, from: number, to: number) => ({ anchor: { line, character: from }, active: { line, character: to } })
  expect(stopAfterEdits([at(3, 1, 3, 1, "f(x)"), at(0, 0, 0, 0, "use a\n"), at(9, 0, 9, 1, "")], 0, [2, 3])).toEqual(place(4, 3, 4))
  expect(stopAfterEdits([at(3, 8, 3, 8, "f(x)"), at(1, 0, 3, 5, "ab")], 0, [2, 3])).toEqual(place(1, 7, 8))
})
