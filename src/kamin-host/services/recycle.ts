// One child per edit. One acknowledgement per path, in edit order.
// Never interpolate a path into PowerShell, including quotes and newlines.
import { spawn } from "node:child_process"
import { lstat, readdir } from "node:fs/promises"
import { createInterface } from "node:readline"

const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
while ($null -ne ($line = [Console]::ReadLine())) {
  try {
    $path = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($line.Substring(1)))
    if ($line[0] -eq 'D') {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($path,'OnlyErrorDialogs','SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($path,'OnlyErrorDialogs','SendToRecycleBin')
    }
    [Console]::WriteLine('OK')
  } catch { [Console]::WriteLine('FAILED'); break }
}`

function start() {
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] })
  const lines = createInterface({ input: child.stdout })
  const replies = lines[Symbol.asyncIterator]()
  const close = () => { child.stdin.end(); lines.close() }
  child.once("error", close)
  child.stdin.once("error", close)
  return {
    close,
    async send(line: string) {
      child.stdin.write(`${line}\n`)
      const result = await replies.next()
      if (result.done || result.value !== "OK") throw new Error("Recycle Bin operation failed")
    },
  }
}

export function recycler(check: (path: string) => void, launch = start) {
  let worker: ReturnType<typeof start> | undefined
  return {
    async put(path: string, recursive: boolean) {
      check(path)
      const s = await lstat(path)
      if (s.isSymbolicLink()) throw new Error("Cannot safely recycle a link")
      if (s.isDirectory() && !recursive && (await readdir(path)).length) {
        throw Object.assign(new Error("Directory not empty"), { code: "ENOTEMPTY" })
      }
      worker ??= launch()
      await worker.send((s.isDirectory() ? "D" : "F") + Buffer.from(path, "utf16le").toString("base64"))
    },
    close() { worker?.close() },
  }
}

export async function trashPath(path: string, recursive = false): Promise<void> {
  const bin = recycler(() => { /* one path, chosen by the person */ })
  try { await bin.put(path, recursive) } finally { bin.close() }
}
