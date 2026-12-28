// Snippets without jumping: the text with its defaults, and the first stop.
import { expect, it } from "vitest"
import { plainSnippet } from "./snippet-text.js"

it.each([
  ["plain", "plain", [5, 5]],
  ["for (${1:item} of ${2:list}) {\n\t$0\n}", "for (item of list) {\n\t\n}", [5, 9]],
  ["log($1)$0", "log()", [4, 4]],
  ["${1|one,two|}!", "one!", [0, 3]],
  ["a ${1:b ${2:c}} d", "a b c d", [2, 5]],
  ["\\$5 \\} $", "$5 } $", [6, 6]],
  ["$TM_FILENAME;${1/x/y/}", ";", [1, 1]],
])("%s", (source, text, stop) => {
  expect(plainSnippet(source)).toEqual({ text, stop })
})

it("keeps the indent of the line it is put on", () => {
  expect(plainSnippet("{\n$1\n}", "  ")).toEqual({ text: "{\n  \n  }", stop: [4, 4] })
})
