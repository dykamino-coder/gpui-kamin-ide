// #15 — deletePath honors the recursive flag (vscode workspace.fs.delete
// semantics): recursive:false removes files + EMPTY dirs but throws on a
// non-empty directory; recursive (default) removes the whole tree.
import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { testDirectories } from "../test-directories.js"
import { trashPath, deletePath, listDir, movePath, writeBytes } from "./file-io.js"

const tmp = testDirectories()

describe("deletePath — recursive flag (#15)", () => {
  it("recursive:false deletes a file", async () => {
    const dir = tmp()
    const f = join(dir, "a.txt")
    writeFileSync(f, "x")
    await deletePath(f, false)
    expect(existsSync(f)).toBe(false)
  })

  it("recursive:false deletes an EMPTY directory", async () => {
    const dir = tmp()
    const sub = join(dir, "empty")
    mkdirSync(sub)
    await deletePath(sub, false)
    expect(existsSync(sub)).toBe(false)
  })

  it("recursive:false THROWS on a non-empty directory (vscode parity)", async () => {
    const dir = tmp()
    const sub = join(dir, "full")
    mkdirSync(sub)
    writeFileSync(join(sub, "child.txt"), "x")
    await expect(trashPath(sub, false)).rejects.toMatchObject({ code: "ENOTEMPTY" })
    await expect(deletePath(sub, false)).rejects.toThrow()
    expect(existsSync(sub)).toBe(true) // untouched
  })

  it("recursive (default) removes the whole tree", async () => {
    const dir = tmp()
    const sub = join(dir, "full")
    mkdirSync(sub)
    writeFileSync(join(sub, "child.txt"), "x")
    await deletePath(sub)
    expect(existsSync(sub)).toBe(false)
  })
})

it("lists directories first and sorts files and links by name together", async () => {
  const dir = tmp()
  const folder = join(dir, "subfolder")
  mkdirSync(folder)
  const names = ["Zoo.txt", "Ålink", "plain.txt", "élink", "bravo.txt"]
  for (const name of names) {
    const child = join(dir, name)
    if (name.endsWith("link")) symlinkSync(folder, child, "junction")
    else writeFileSync(child, "x")
  }
  const entries = await listDir(dir)
  const sorted = names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
  expect(entries.map(e => e.name)).toEqual(["subfolder", ...sorted])
  expect(entries.find(e => e.name === "élink")?.type).toBe("symlink")
})

it("keeps an occupied directory after a failed overwrite", async () => {
  const dir = tmp()
  const out = join(dir, "out")
  mkdirSync(out)
  const keep = join(out, "keep")
  writeFileSync(keep, "safe")
  await expect(movePath(join(dir, "absent"), out, true)).rejects.toThrow()
  expect(readFileSync(keep, "utf8")).toBe("safe")
  await expect(movePath(keep, out, true)).rejects.toThrow()
  expect(readFileSync(keep, "utf8")).toBe("safe")
})

it("uses native replacement without removing an identical source", async () => {
  const dir = tmp()
  const src = join(dir, "from")
  const dst = join(dir, "to")
  writeFileSync(src, "fresh")
  writeFileSync(dst, "prior")
  await movePath(src, src, true)
  await movePath(src, dst, true)
  expect(readFileSync(dst, "utf8")).toBe("fresh")
})

it("leaves siblings alone after concurrent writes and failed publication", async () => {
  const dir = tmp()
  const dst = join(dir, "note")
  const sibling = `${dst}.tmp`
  writeFileSync(sibling, "keep")
  await Promise.all(["a", "b"].map(text => writeBytes(dst, Buffer.from(text))))
  expect(["a", "b"]).toContain(readFileSync(dst, "utf8"))
  expect(readFileSync(sibling, "utf8")).toBe("keep")
  const folder = join(dir, "other")
  mkdirSync(folder)
  await expect(writeBytes(folder, Buffer.from("bad"))).rejects.toThrow()
  expect(readdirSync(dir).sort()).toEqual(["note", "note.tmp", "other"])
})

it("does not replace a destination created after preflight", async () => {
  const dir = tmp()
  const path = join(dir, "claimed")
  writeFileSync(path, "keep")
  await expect(writeBytes(path, Buffer.from("late"), false)).rejects.toMatchObject({ code: "EEXIST" })
  expect(readFileSync(path, "utf8")).toBe("keep")
  expect(readdirSync(dir)).toEqual(["claimed"])
})
