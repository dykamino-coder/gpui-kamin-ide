// The variables of a snippet, with the clock and chance held still.
import { join } from "node:path"
import { expect, it } from "vitest"
import { snippetInPlace } from "./snippet-text.js"

const root = join(process.cwd(), "work")
const start = { startLine: 0, startChar: 0, endLine: 0, endChar: 0 }
// Local time on purpose: that is the time of the person.
const now = new Date(2026, 2, 5, 7, 8, 9, 4)

function put(source: string, path = join(root, "src", "main.rs"), folder: string | null = root): string {
  let drawn = 0
  const outside = { now, random: () => [0.5, 0.000001][drawn++ % 2] ?? 0, uuid: () => `id-${drawn++}` }
  return snippetInPlace(source, { path, content: "", folder }, start, false, outside).text
}

it("knows the time", () => {
  expect(put("$CURRENT_YEAR-$CURRENT_MONTH-$CURRENT_DATE $CURRENT_HOUR:$CURRENT_MINUTE:$CURRENT_SECOND.$CURRENT_MILLISECOND")).toBe("2026-03-05 07:08:09.004")
  expect(put("$CURRENT_YEAR_SHORT $CURRENT_MONTH_NAME $CURRENT_MONTH_NAME_SHORT $CURRENT_DAY_NAME $CURRENT_DAY_NAME_SHORT")).toBe("26 March Mar Thursday Thu")
  expect(put("$CURRENT_SECONDS_UNIX $CURRENT_MILLISECONDS_UNIX")).toBe(`${Math.floor(now.getTime() / 1000)} ${now.getTime()}`)
})

it.each([[0, "+00:00"], [-330, "+05:30"], [210, "-03:30"]])("an offset of %i minutes is %s", (minutes, text) => {
  const outside = { now: Object.assign(new Date(now), { getTimezoneOffset: () => minutes }), random: () => 0, uuid: () => "" }
  expect(snippetInPlace("$CURRENT_TIMEZONE_OFFSET", { path: "/a", content: "", folder: null }, start, false, outside).text).toBe(text)
})

it("draws anew for every place and keeps what a repeated stop shows", () => {
  expect(put("$RANDOM $RANDOM")).toBe("500000 000001")
  expect(put("$RANDOM_HEX")).toBe("800000")
  expect(put("${1:$UUID} $1 $UUID")).toBe("id-0 id-0 id-1")
})

it("knows the folder and the file in it", () => {
  expect(put("$WORKSPACE_NAME|$WORKSPACE_FOLDER|$RELATIVE_FILEPATH")).toBe(`work|${root}|${join("src", "main.rs")}`)
  const outside = join(root, "..", "other.rs")
  expect(put("$RELATIVE_FILEPATH", outside)).toBe(outside)
  expect(put("$RELATIVE_FILEPATH", outside, null)).toBe(outside)
  expect(() => put("$WORKSPACE_NAME", outside, null)).toThrow("WORKSPACE_NAME")
})

it.each([
  ["a.rs", "// /* */"], ["a.TSX", "// /* */"], ["a.py", '# """ """'], ["q.sql", "-- /* */"],
])("comments of %s are %s", (name, text) => {
  expect(put("$LINE_COMMENT $BLOCK_COMMENT_START $BLOCK_COMMENT_END", name)).toBe(text)
})

it("refuses a comment mark the language does not have or nobody knows", () => {
  expect(put("$BLOCK_COMMENT_START x $BLOCK_COMMENT_END", "a.html")).toBe("<!-- x -->")
  expect(put("$LINE_COMMENT", "Makefile")).toBe("#")
  for (const [mark, name] of [["LINE_COMMENT", "a.css"], ["BLOCK_COMMENT_END", "a.toml"], ["LINE_COMMENT", "a.unknown"], ["LINE_COMMENT", "notes"]] as const) {
    expect(() => put(`$${mark}`, name)).toThrow(mark)
  }
  expect(put("${LINE_COMMENT:;}", "a.unknown")).toBe(";")
})
