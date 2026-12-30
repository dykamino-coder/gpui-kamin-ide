//! Путь снимка shell → parent → child → kaminide.sessions, независимо от фокуса.
import { resolve } from "node:path"
import { expect, it } from "vitest"
import { SessionsApi } from "../../exthost/api/sessions.js"
import { buildInvokeTable } from "./child-invoke.js"
import { buildSessionsHost } from "./child-proxies.js"
import { exthostMethods } from "./parent-methods.js"

it("keeps selections per session, including distinct ranges of the same file", async () => {
  const calls = buildInvokeTable({} as never, value => value)
  const methods = new Map(exthostMethods({
    invoke: (key: string, ...args: unknown[]) => Promise.resolve(calls[key]?.(...args)),
  } as never, ""))
  const report = methods.get("kamin:editor:session")
  const focus = methods.get("kamin:editor:active")
  if (!report || !focus) throw new Error("Missing editor route")
  const noop = () => ({ dispose() { /* нет ресурсов */ } })
  const api = new SessionsApi(buildSessionsHost({
    sessions: { snapshot: () => null, onChange: noop, onActiveChange: noop },
  } as never))
  const changes: string[] = []
  api.onDidChangeEditorSelection(id => changes.push(id))
  const a = { path: resolve("sample.ts"), startLine: 2, endLine: 4, text: "first" }
  const b = { ...a, startLine: 4, text: "second" }
  await report("a", a)
  await report("b", b)
  await focus(a.path)
  await report("a", { ...a })
  await focus(null)
  expect(changes).toEqual(["a", "b"])
  expect(api.getEditorSelection("a")).toEqual(a)
  expect(api.getEditorSelection("b")).toEqual(b)
  expect(api.getEditorSelection("c")).toBeNull()
  await report("a", null)
  expect(api.getEditorSelection("a")).toBeNull()
  expect(api.getEditorSelection("b")).toEqual(b)
  await report("b", { ...b, startLine: 0 })
  expect(api.getEditorSelection("b")).toBeNull()
  expect(changes).toEqual(["a", "b", "a", "b"])
  const column = { ...a, text: "ab\n\nxy", ranges: [[2, 1, 2, 3, 2], [3, 1, 3, 1, 0], [4, 3, 4, 5, 2]] }
  await report("a", column)
  await report("a", structuredClone(column))
  expect(api.getEditorSelection("a")).toEqual(column)
  expect(Object.isFrozen(api.getEditorSelection("a")?.ranges?.[0])).toBe(true)
  await report("a", { ...column, ranges: [column.ranges[0], [3, 2, 3, 2, 0], column.ranges[2]] })
  expect(changes.slice(4)).toEqual(["a", "a"])
  await report("a", { ...column, ranges: [[2, 3, 2, 1, -2]] })
  expect(api.getEditorSelection("a")).toBeNull()
  await report("a", { ...a, text: `${"a".repeat(39_999)}😀` })
  expect(api.getEditorSelection("a")?.text).toBe(`${"a".repeat(39_999)}\n… [truncated]`)
  await report("a", { ...a, text: "x".repeat(40_001) })
  expect(api.getEditorSelection("a")?.text).toBe(`${"x".repeat(40_000)  }\n… [truncated]`)
  await report("a", null)
  api.dispose()
})
