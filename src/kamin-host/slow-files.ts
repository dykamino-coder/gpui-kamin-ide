// Install before either service graph loads. Report only the outer public call
// (e.g. appendFileSync may call writeFileSync, openSync and writeSync itself).
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import { join } from "node:path"
import { getCallSites } from "node:util"

const SLOW_MS = 250
const FRAME_COUNT = 12
const stores = /(?:^|\/)(sessions|workspace|global-state|workspace-state|secrets|webview-panels|config|app-prefs|settings|package|open-claude-bridge-config)\.json(?:\.|$)/
const callers = new Map([
  ["setWorkspaceFolder", "workspace-guard"],
  ["applyWorkspaceFolder", "workspace-switch"],
  ["watchWorkspace", "workspace-watch"],
  ["cleanStoreTemps", "store-cleanup"],
  ["recover", "store-recovery"],
  ["checkStoragePath", "extension-storage"],
  ["writeRecord", "incident-log"],
  ["writeRaw", "host-log"],
  ["closeDescriptor", "log"],
])

// No raw arguments, stack strings, function names or exceptions in the log.
// The numeric site identifies even an unrecognised call in the shipped bundle.
function describe(arg: unknown): string {
  const path = typeof arg === "string" ? arg.replaceAll("\\", "/") : ""
  const frames = getCallSites(FRAME_COUNT, { sourceMap: false }).slice(2)
  const site = frames.find(f => !f.scriptName.startsWith("node:"))
  const label = frames.map(f => callers.get(f.functionName)).find(Boolean)
  const purpose = stores.exec(path)?.[1] ?? label
    ?? (path.includes("/webview-view-states") ? "view-draft"
      : /\.log(?:\.\d+)?$/.test(path) ? "log"
      : typeof arg === "number" ? "descriptor" : "file")
  return `purpose=${purpose} site=${site?.lineNumber ?? 0}:${site?.columnNumber ?? 0}`
}

export function timeFiles(api: object, report: (line: string) => void): void {
  let inside = false
  function wrap(target: object, key: string, name = key): void {
    const fn = Reflect.get(target, key) as unknown
    if (typeof fn !== "function") return
    if (key === "realpathSync") wrap(fn, "native", "realpathSync.native")
    Reflect.set(target, key, new Proxy(fn as (...args: unknown[]) => unknown, {
      apply(original, receiver, args) {
        if (inside) return Reflect.apply(original, receiver, args)
        const start = performance.now()
        inside = true
        try {
          return Reflect.apply(original, receiver, args)
        } finally {
          try {
            const ms = performance.now() - start
            if (ms >= SLOW_MS) report(`op=${name} ms=${Math.round(ms)} ${describe(args[0])}`)
          } catch { /* diagnostics must never change an fs result or exception */ }
          inside = false
        }
      },
    }))
  }
  for (const key of Object.keys(api)) if (key.endsWith("Sync")) wrap(api, key)
}

export function monitorFiles(role: "parent" | "child", dataDir: string): void {
  const log = join(dataDir, "slow-files.log")
  timeFiles(fs, line => {
    fs.appendFile(log, `${new Date().toISOString()} [slow-file ${role}] ${line}\n`, () => { /* best effort, including a full disk */ })
  })
  syncBuiltinESMExports()
}
