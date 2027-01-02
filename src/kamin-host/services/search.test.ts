// Quick Open: which files come first, and how long one list serves.
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { findFile } from "./search.js"
import { setWorkspaceFolderMirror } from "./workspace.js"

const { projectFiles, listing } = vi.hoisted(() => ({ projectFiles: vi.fn(), listing: { complete: true } }))
vi.mock("./project-files.js", () => ({
  projectListing: async (root: string, ignored: boolean) => ({ files: await projectFiles(root, ignored) as string[], ...listing }),
}))

const names = async (query: string) => (await findFile(query)).map(file => file.rel)
beforeEach(() => {
  vi.useFakeTimers()
  projectFiles.mockReset()
  listing.complete = true
  setWorkspaceFolderMirror("/w")
})
afterEach(async () => {
  setWorkspaceFolderMirror(null)
  await findFile("")
  vi.useRealTimers()
})

it("keeps the order of the list on ties at the Quick Open cutoff", async () => {
  const tied = Array.from({ length: 90 }, (_, i) => `File${100 + i}.ts`)
  const files = ["aFile.ts", ...tied, "file.ts", "src/other.ts"]
  projectFiles.mockResolvedValue(files)
  expect(await names(" FiLE ")).toEqual(["file.ts", ...tied.slice(0, 49)])
  expect(await names(" ")).toEqual(files.slice(0, 50))
  expect(await findFile("src/")).toMatchObject([{ rel: "src/other.ts", abs: join("/w", "src/other.ts") }])
})

it("lists the files anew for every opened window and once for the texts typed into it", async () => {
  projectFiles.mockResolvedValueOnce(["a.ts"]).mockResolvedValueOnce(["a.ts", "ab.ts"]).mockResolvedValue(["other.ts"])
  expect(await names("")).toEqual(["a.ts"])
  expect(await names("a")).toEqual(["a.ts"])
  expect(projectFiles).toHaveBeenCalledExactlyOnceWith("/w", false)
  await names("")
  expect(await names("a")).toEqual(["a.ts", "ab.ts"])
  setWorkspaceFolderMirror("/v")
  expect(await names("o")).toEqual(["other.ts"])
  expect(projectFiles).toHaveBeenLastCalledWith("/v", false)
})

it("drops the list after the window, and a list that failed at once", async () => {
  projectFiles.mockRejectedValueOnce(new Error("not available")).mockResolvedValue(["a.ts"])
  await expect(findFile("a")).rejects.toThrow("not available")
  expect(await names("a")).toEqual(["a.ts"])
  await vi.advanceTimersByTimeAsync(50_000)
  await names("a")
  await vi.advanceTimersByTimeAsync(50_000)
  expect(projectFiles).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(vi.getTimerCount()).toBe(0)
  await names("a")
  expect(projectFiles).toHaveBeenCalledTimes(3)
})

it("finds a file by its path, however deep it is and whichever way the slashes lean", async () => {
  const deep = `${"packages/some-long-name/".repeat(6)}view.ts`
  projectFiles.mockResolvedValue([`${deep}x`, deep, "src/view.ts"])
  expect(await names(deep)).toEqual([deep, `${deep}x`])
  expect(await names("Some-Long-Name\\view.ts")).toEqual([deep, `${deep}x`])
  expect(await names("nothing/view.ts")).toEqual([])
})

it("shows what a broken-off listing has and never says that the rest is not there", async () => {
  listing.complete = false
  projectFiles.mockResolvedValue(["a.ts"])
  expect(await names("a")).toEqual(["a.ts"])
  await expect(findFile("zebra")).rejects.toThrow("not complete")
  expect(projectFiles).toHaveBeenCalledOnce()
})
