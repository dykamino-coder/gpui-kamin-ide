import { afterEach, expect, it, vi } from "vitest"
import { timeFiles } from "./slow-files.js"

afterEach(() => { vi.restoreAllMocks() })

it("reports one slow outer call including throws without filenames or errors", () => {
  const now = vi.spyOn(performance, "now")
  const error = Error("private")
  const api = {
    existsSync() { return true },
    writeSync() { throw error },
    appendFileSync(path: string) { if (path) this.writeSync() },
    realpathSync: Object.assign(() => "", { native: () => "private" }),
  }
  const lines: string[] = []
  timeFiles(api, line => lines.push(line))
  now.mockReturnValueOnce(0).mockReturnValueOnce(249)
  expect(api.existsSync()).toBe(true)
  expect(lines).toEqual([])
  now.mockReturnValueOnce(300).mockReturnValueOnce(559)
  expect(() => { api.appendFileSync("C:\\private\\sessions.json.uuid.tmp") }).toThrow(error)
  now.mockReturnValueOnce(600).mockReturnValueOnce(850)
  expect(api.realpathSync.native()).toBe("private")
  expect(lines).toEqual([
    expect.stringMatching(/^op=appendFileSync ms=259 purpose=sessions site=\d+:\d+$/),
    expect.stringMatching(/^op=realpathSync.native ms=250 purpose=file site=\d+:\d+$/),
  ])
})
