// Stage the Node host and built-in extensions for the Windows installer.
// build_installer.mjs expands payload/runtime.tar.zst into dist-installer/runtime
// before the complete installer is compressed. The intermediate archive can
// use fast compression without changing the installed files.
//
// KAMIN_PAYLOAD_ZSTD_LEVEL overrides the intermediate compression level.
// KAMIN_PAYLOAD_FORCE=1 refreshes both the dependency and archive caches.

import { createHash } from "node:crypto"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { runNpm } from "../extensions/claude-bridge/packages/pack-npm.mjs"
import { packTarZstd } from "./release/setup-payload.mjs"
import { runtimeDependencyPlan } from "./runtime-dependencies.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const payloadDir = join(root, "payload")
const stagingDir = join(payloadDir, ".staging")
const runtimeDir = join(stagingDir, "runtime")
const outPath = join(payloadDir, "runtime.tar.zst")
const outHashPath = `${outPath}.hash`
// Persistent across builds — the runtime deps rarely change, so we cache the
// resolved node_modules and reinstall only when the dep ranges / node change.
const depsCacheDir = join(payloadDir, ".deps-cache")
const depsModules = join(depsCacheDir, "node_modules")
const depsHashPath = join(depsCacheDir, ".hash")

const hostBundle = join(root, "dist-host", "kamin-host.mjs")
const builtinSrc = join(root, "builtin-extensions")

const ZSTD_LEVEL = Number(process.env.KAMIN_PAYLOAD_ZSTD_LEVEL) || 3
const FORCE = process.env.KAMIN_PAYLOAD_FORCE === "1"
const CHECK = process.argv.includes("--check")

function fail(message) {
  console.error(`[payload] ${message}`)
  process.exit(1)
}

function mb(bytes) {
  return `${(bytes / 1_048_576).toFixed(1)} MB`
}

/** Stable content hash of one file. */
function hashFile(p) {
  return createHash("sha256").update(readFileSync(p)).digest("hex")
}

/** Stable content hash of a directory tree (sorted relpath + bytes). */
function hashTree(dir) {
  const h = createHash("sha256")
  const walk = (d) => {
    for (const name of readdirSync(d).sort()) {
      const full = join(d, name)
      const st = statSync(full)
      if (st.isDirectory()) walk(full)
      else h.update(relative(dir, full)).update(readFileSync(full))
    }
  }
  walk(dir)
  return h.digest("hex")
}

// The payload installs the same resolved graph that npm ci and tests consume.
function resolveRuntimePlan() {
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"))
  return runtimeDependencyPlan(manifest, lock)
}

/** Identity includes exact transitive resolutions, not just manifest ranges. */
function depsHash(plan) {
  return createHash("sha256")
    .update(JSON.stringify(plan))
    .update(process.version).update(process.platform).update(process.arch)
    .digest("hex")
}

// Fresh, dev-free install of just the runtime deps → a minimal node_modules
// with the checked transitive closure. Cached: reinstalled only when the locked
// graph or Node version changes.
function ensureRuntimeDeps(plan, want) {
  if (!FORCE && existsSync(depsModules) && existsSync(depsHashPath) && readFileSync(depsHashPath, "utf8") === want) {
    console.log("[payload] runtime deps cache hit — skip npm install")
    return
  }
  rmSync(depsCacheDir, { recursive: true, force: true })
  mkdirSync(depsCacheDir, { recursive: true })
  writeFileSync(
    join(depsCacheDir, "package.json"),
    `${JSON.stringify(plan.manifest, null, 2)}\n`,
  )
  writeFileSync(join(depsCacheDir, "package-lock.json"), `${JSON.stringify(plan.lock, null, 2)}\n`)
  console.log("[payload] installing locked runtime deps (npm ci --omit=dev)…")
  // Scripts stay ENABLED: node-pty-prebuilt-multiarch's install step lays
  // down the prebuilt .node binary for this platform.
  runNpm(["ci", "--omit=dev", "--no-audit", "--no-fund"], { cwd: depsCacheDir, stdio: "inherit" })
  pruneForeignPrebuilds(depsModules)
  writeFileSync(depsHashPath, want)
}

// node-pty-prebuilt-multiarch ships prebuilt binaries for every OS/arch
// under prebuilds/<platform>-<arch>; we only run on the host platform.
// (On Windows the live binary is build/Release/*.node — kept untouched —
// and prebuilds holds only the foreign Linux blobs, so all get dropped.)
function pruneForeignPrebuilds(modulesDir) {
  const ptyPrebuilds = join(modulesDir, "@homebridge", "node-pty-prebuilt-multiarch", "prebuilds")
  if (!existsSync(ptyPrebuilds)) return
  const keep = `${process.platform}-${process.arch}`
  let removed = 0
  for (const entry of readdirSync(ptyPrebuilds)) {
    if (entry === keep) continue
    rmSync(join(ptyPrebuilds, entry), { recursive: true, force: true })
    removed += 1
  }
  console.log(`[payload] pruned ${removed} foreign node-pty prebuild dir(s), kept ${keep}`)
}

function assembleRuntime() {
  mkdirSync(runtimeDir, { recursive: true })
  // build_installer.mjs renames this copy to kaminhost.exe.
  cpSync(process.execPath, join(runtimeDir, "node.exe"))
  cpSync(hostBundle, join(runtimeDir, "kamin-host.mjs"))
  cpSync(depsModules, join(runtimeDir, "node_modules"), { recursive: true })
  // Dev/test-only fixtures stay in the repo (loader.test.ts drives them) but are
  // NOT shipped — the production app loads ONLY the real builtin (claude-bridge).
  const NOT_SHIPPED = new Set(["hello-world", "welcome", "icon-theme-fixture"])
  cpSync(builtinSrc, join(runtimeDir, "builtin-extensions"), {
    recursive: true,
    filter: (src) => {
      const rel = relative(builtinSrc, src)
      if (!rel) return true // the builtin-extensions root itself
      const top = rel.split(/[\\/]/)[0]
      return !NOT_SHIPPED.has(top)
    },
  })
}

async function pack() {
  const staged = join(stagingDir, "runtime.tar.zst")
  await packTarZstd(runtimeDir, readdirSync(runtimeDir), ZSTD_LEVEL, staged)
  renameSync(staged, outPath)
}

/** Hash of everything that determines the archive bytes. */
function payloadHash(dependencies) {
  return createHash("sha256")
    .update(hashFile(hostBundle))
    .update(hashTree(builtinSrc))
    .update(dependencies)
    .update(`zstd:${String(ZSTD_LEVEL)}`)
    .update(`node:${process.version}`)
    .digest("hex")
}

async function main() {
  if (!existsSync(hostBundle)) fail("dist-host/kamin-host.mjs missing — run `npm run build:host` first")
  if (!existsSync(builtinSrc)) fail("builtin-extensions/ missing")

  const plan = resolveRuntimePlan()
  const dependencies = depsHash(plan)
  const want = payloadHash(dependencies)
  if (CHECK) {
    if (!existsSync(outPath) || !existsSync(outHashPath)) {
      fail("runtime payload missing — run `npm run build:payload`")
    }
    if (readFileSync(outHashPath, "utf8") !== want) {
      fail("runtime payload is stale — run `npm run build:payload`")
    }
    console.log(`[payload] verified current (${mb(statSync(outPath).size)})`)
    return
  }

  // Skip the expensive tar+zstd when the inputs are unchanged — the existing
  // archive already contains the requested runtime.
  if (!FORCE && existsSync(outPath) && existsSync(outHashPath) && readFileSync(outHashPath, "utf8") === want) {
    console.log(`[payload] unchanged — skip pack (${mb(statSync(outPath).size)})`)
    return
  }

  ensureRuntimeDeps(plan, dependencies)
  rmSync(stagingDir, { recursive: true, force: true })
  mkdirSync(stagingDir, { recursive: true })
  assembleRuntime()
  await pack()
  writeFileSync(outHashPath, want)
  rmSync(stagingDir, { recursive: true, force: true })
  console.log(`[payload] done — ${mb(statSync(outPath).size)} runtime archive`)
}

main().catch((err) => fail(err?.stack ?? String(err)))
