import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, expect, it } from "vitest"
import { flushCompiledCode, keepCompiledCode } from "./compiled-code"

const dir = mkdtempSync(join(tmpdir(), "compiled-code-"))
afterAll(() => { rmSync(dir, { recursive: true, force: true }) })

it("writes what was compiled of an extension without waiting for the exit", () => {
  keepCompiledCode(dir)
  writeFileSync(join(dir, "extension.cjs"), "exports.activate = () => 'on'\n")
  const { activate } = createRequire(import.meta.url)(join(dir, "extension.cjs")) as { activate: () => string }
  expect(activate()).toBe("on")
  flushCompiledCode()
  expect(readdirSync(join(dir, "compiled-code"), { recursive: true, withFileTypes: true }).some((entry) => entry.isFile())).toBe(true)
})