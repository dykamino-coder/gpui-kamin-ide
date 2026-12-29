import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { expect, it, vi } from "vitest"
import { testDirectories } from "../test-directories.js"
import { recycler } from "./recycle.js"

const tmp = testDirectories()
it("sends paths as data over one channel and surfaces the failing reply", async () => {
  const dir = tmp()
  const a = join(dir, "a'$x.txt")
  const b = join(dir, "файл.txt")
  for (const p of [a, b]) writeFileSync(p, "kept")
  const send = vi.fn((line: string): Promise<void> => {
    const path = Buffer.from(line.slice(1), "base64").toString("utf16le")
    expect(line[0]).toBe("F")
    expect(readFileSync(path, "utf8")).toBe("kept")
    return path === b ? Promise.reject(new Error("denied")) : Promise.resolve()
  })
  const close = vi.fn()
  const start = vi.fn(() => ({ send, close }))
  const bin = recycler(vi.fn(), start)
  await bin.put(a, false)
  await expect(bin.put(b, false)).rejects.toThrow("denied")
  bin.close()
  expect(start).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledOnce()
})
