import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/** Only sample a long, silent direct ripgrep child. No command line or file
 * paths from the search are passed to the counter probe. */
export async function searchBytesRead(pid: number, signal: AbortSignal): Promise<number> {
  if (process.platform === 'linux') {
    const data = await readFile('/proc/' + pid + '/io', { encoding: 'utf8', signal })
    return Number(/^rchar:\s*(\d+)/m.exec(data)?.[1])
  }
  const root = process.env.SystemRoot
  if (process.platform !== 'win32' || !root || !Number.isSafeInteger(pid) || pid <= 0) return NaN
  const exe = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = `(Get-CimInstance -ClassName Win32_Process -Filter 'ProcessId=${pid}' -Property ReadTransferCount).ReadTransferCount`
  return new Promise(resolve => {
    execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', command],
      { signal, windowsHide: true, timeout: 5000, maxBuffer: 4096, encoding: 'utf8' },
      (err, output) => resolve(!err && /^\d+$/.test(output.trim()) ? Number(output) : NaN))
  })
}
