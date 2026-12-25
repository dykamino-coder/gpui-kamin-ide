import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const protectedNames = ['.claude', '.kbridge', '.kamin-bridge', '.codex', '.antigravity']

/** Metadata only: never open files or follow directory symlinks/junctions. */
export function snapshotHome(home) {
  if (process.platform === 'win32') {
    // Directory enumeration supplies cached Win32 metadata. A separate lstat
    // for every cached CLI/plugin file can take minutes on a populated profile.
    const script = fileURLToPath(new URL('./windows-home-metadata.ps1', import.meta.url))
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-metadata-'))
    let result
    try {
      result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-File', script], {
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024,
        env: {
          ...process.env,
          BRIDGE_TEST_GUARD_ROOT: path.resolve(home),
          PSModuleAnalysisCachePath: path.join(scratch, 'ModuleAnalysisCache'),
        },
      })
    } finally {
      fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
    }
    if (result.error || result.status !== 0) throw new Error('Bridge home sentinel: metadata scan failed')
    return new Map(
      result.stdout
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const separator = line.indexOf('\t')
          return [line.slice(0, separator), line.slice(separator + 1)]
        }),
    )
  }
  const entries = new Map()
  function visit(relative) {
    const absolute = path.join(home, relative)
    let stat
    try {
      stat = fs.lstatSync(absolute, { bigint: true })
    } catch (error) {
      if (error.code === 'ENOENT') return
      throw error
    }
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(absolute)) visit(path.join(relative, name))
    } else {
      entries.set(relative, `${stat.mtimeNs}:${stat.size}:${stat.mode}`)
    }
  }
  for (const name of protectedNames) visit(name)
  return entries
}

export function createHomeGuard(home) {
  const before = snapshotHome(home)
  return () => {
    const after = snapshotHome(home)
    const names = new Set([...before.keys(), ...after.keys()])
    const changed = [...names].filter((name) => before.get(name) !== after.get(name))
    if (changed.length) {
      const counts = protectedNames.map(
        (root) => `${root}=${changed.filter((name) => name === root || name.startsWith(root + path.sep)).length}`,
      )
      // Do not disclose the operator's filenames in CI output.
      throw new Error(`Bridge home sentinel: ${changed.length} real-home file(s) changed (${counts.join(', ')})`)
    }
  }
}
