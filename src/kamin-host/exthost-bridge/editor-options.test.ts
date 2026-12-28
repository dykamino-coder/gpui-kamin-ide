import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, beforeAll, expect, it } from "vitest"
import { initConfig, updateConfig } from "../services/config.js"
import { shareEditorOptions } from "./editor-options.js"

const data = mkdtempSync(join(tmpdir(), "kamin-editor-options-"))
beforeAll(() => { initConfig(data) })
afterAll(() => { rmSync(data, { recursive: true, force: true }) })

it("sends the editor's options at once and again only when one of them changes", async () => {
  const sent: unknown[] = []
  const stop = shareEditorOptions((channel, payload) => { sent.push([channel, JSON.parse(JSON.stringify(payload))]) })
  expect(sent).toEqual([["kamin:editor:options", {}]])
  await updateConfig("editor.fontSize", 15, 1)
  await updateConfig("tabSize", 3, 1)
  expect(sent).toHaveLength(1)
  await updateConfig("editor.tabSize", 8, 1)
  await updateConfig("editor.insertSpaces", false, 1)
  expect(sent.at(-1)).toEqual(["kamin:editor:options", { tabSize: 8, insertSpaces: false }])
  stop()
  await updateConfig("editor.tabSize", 2, 1)
  expect(sent).toHaveLength(3)
})
