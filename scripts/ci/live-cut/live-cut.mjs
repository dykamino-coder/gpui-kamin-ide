// Live Cut/Paste check of an installed client in a disposable Windows session.
// node live-cut.mjs <srcRoot> <dstRoot> <srcSession> <dstSession> <outDir> [dry]
import { execFileSync } from "node:child_process"
import * as fs from "node:fs"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
const [src, dst, srcId, dstId, out, dry] = process.argv.slice(2)
const { requestProbe } = await import(pathToFileURL(join(process.cwd(), "scripts/probe-client.mjs")).href)
const wait = ms => new Promise(r => setTimeout(r, ms))
const probe = async q => { const r = await requestProbe(q); if (!r.ok) throw new Error(JSON.stringify(q) + " -> " + JSON.stringify(r).slice(0, 300)); return r }
const shot = async n => { try { await probe({ cmd: "screenshot", path: join(out, n + ".png") }) } catch (e) { console.log("no shot", n, e.message) } }
const key = k => probe({ cmd: "keystroke", keys: k, key: k, name: k })
const results = []
const note = (name, ok, data) => { results.push({ name, ok, ...data }); console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(data)) }
const until = async (f, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await wait(100) } return false }
const isDir = (root, n) => { const s = fs.lstatSync(join(root, n)); return s.isDirectory() && !s.isSymbolicLink() }
const rows = root => fs.readdirSync(root).sort((a, b) => (isDir(root, b) - isDir(root, a)) || (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
async function pick(root, name) {
  const i = rows(root).indexOf(name)
  if (i < 0) throw new Error("no row " + name)
  const { regions } = await probe({ cmd: "tree" })
  const x = regions["picker-anchor-rightTop"].x - 60, y = Number(process.env.ROW0 ?? 126) + Number(process.env.STEP ?? 22.4) * i
  await probe({ cmd: "click", x, y }); await wait(900)
  if (isDir(root, name)) { await probe({ cmd: "click", x, y }); await wait(900) }
  const { selected } = await probe({ cmd: "treesel" })
  if (selected.length !== 1 || !selected[0].toLowerCase().endsWith("\\" + name.toLowerCase())) { await shot("bad-pick-" + name); throw new Error("picked " + JSON.stringify(selected) + " for " + name) }
}
const session = async id => { await probe({ cmd: "emit", kind: "activateSession", id }); await wait(2500) }
const cut = async name => { await session(srcId); await pick(src, name); if (!dry) await key("ctrl-x"); await wait(700) }
const paste = async () => { await session(dstId); await pick(dst, "hold"); if (!dry) await key("ctrl-v") }
const at = (...p) => join(dst, "hold", ...p)
const step = async (name, f) => { try { await f() } catch (e) { note(name, false, { error: String(e.message ?? e) }) } await shot(name.replace(/\W+/g, "-")) }
await wait(4000)
await session(srcId); await shot("start-src")
await step("marked file", async () => {
  await cut("marked.txt"); await paste()
  if (dry) return
  await until(() => fs.existsSync(at("marked.txt")) && !fs.existsSync(join(src, "marked.txt")))
  let zone = ""; try { zone = fs.readFileSync(at("marked.txt") + ":Zone.Identifier", "utf8") } catch (e) { zone = "none: " + e.code }
  const text = fs.existsSync(at("marked.txt")) ? fs.readFileSync(at("marked.txt"), "utf8") : null
  note("marked file", text === "MARKED" && zone.includes("ZoneId=3") && !fs.existsSync(join(src, "marked.txt")), { text, zone: zone.replace(/\s+/g, " "), sourceLeft: fs.existsSync(join(src, "marked.txt")) })
})
await step("no return by Undo across disks", async () => {
  if (dry) return
  await key("ctrl-z"); await wait(2500)
  note("no return by Undo across disks", fs.existsSync(at("marked.txt")) && !fs.existsSync(join(src, "marked.txt")), { destination: fs.existsSync(at("marked.txt")), source: fs.existsSync(join(src, "marked.txt")) })
})
await step("folder with a link", async () => {
  await cut("tree"); await paste()
  if (dry) return
  await until(() => fs.existsSync(at("tree")) && !fs.existsSync(join(src, "tree")))
  const link = fs.existsSync(at("tree")) ? fs.lstatSync(at("tree", "jn")).isSymbolicLink() : null
  const two = fs.existsSync(at("tree", "inner", "two.txt")) ? fs.readFileSync(at("tree", "inner", "two.txt"), "utf8") : null
  note("folder with a link", link === true && two === "TWO" && fs.existsSync(at("tree", "empty")) && !fs.existsSync(join(src, "tree")) && fs.existsSync(join(src, "target", "t.txt")),
    { linkStaysLink: link, two, emptyFolder: fs.existsSync(at("tree", "empty")), sourceLeft: fs.existsSync(join(src, "tree")), linkTargetKept: fs.existsSync(join(src, "target", "t.txt")) })
})
await step("file added while the folder is copied", async () => {
  await cut("big"); await session(dstId); await pick(dst, "hold")
  if (dry) return
  const copied = () => { try { return fs.readdirSync(at("big")).length } catch { return 0 } }
  await key("ctrl-v")
  const end = Date.now() + 40000
  while (copied() < 2500 && Date.now() < end) await wait(5)
  const seen = copied()
  // The copy has passed this name already, and f0.bin too.
  fs.writeFileSync(join(src, "big", "a-late.txt"), "LATE"); fs.writeFileSync(join(src, "big", "f0.bin"), "CHANGED")
  let quiet = 0, last = -1; while (quiet < 40 && Date.now() < end + 30000) { const c = copied(); quiet = c === last ? quiet + 1 : 0; last = c; await wait(200) }
  await shot("after-late-file")
  const source = fs.existsSync(join(src, "big")) ? fs.readdirSync(join(src, "big")).length : 0
  const late = fs.existsSync(join(src, "big", "a-late.txt")) || fs.existsSync(at("big", "a-late.txt"))
  note("file added while the folder is copied", seen >= 2500 && seen < 6000 && late && source === 6001, { filesCopiedWhenChanged: seen, sourceFiles: source, lateFileKept: late, copyFiles: copied(), destination: fs.readdirSync(join(dst, "hold")) })
})
await step("other copy after the cut", async () => {
  await cut("plain.txt")
  if (dry) return
  execFileSync("powershell", ["-NoProfile", "-Command", "Set-Clipboard -Value other"])
  await paste(); await wait(3000)
  note("other copy after the cut", fs.existsSync(join(src, "plain.txt")) && !fs.existsSync(at("plain.txt")), { source: fs.existsSync(join(src, "plain.txt")), destination: fs.existsSync(at("plain.txt")) })
})
await step("cut twice then paste twice", async () => {
  await cut("plain.txt"); await paste()
  if (dry) return
  await until(() => fs.existsSync(at("plain.txt")) && !fs.existsSync(join(src, "plain.txt"))); await wait(800)
  await pick(dst, "hold"); await key("ctrl-v"); await wait(2500)
  note("cut twice then paste twice", fs.readdirSync(join(dst, "hold")).filter(n => n.startsWith("plain")).length === 1 && !fs.existsSync(join(src, "plain.txt")), { destination: fs.readdirSync(join(dst, "hold")) })
})
fs.writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1))
console.log("done", results.filter(r => r.ok).length, "of", results.length)
process.exit(results.every(r => r.ok) ? 0 : 1)