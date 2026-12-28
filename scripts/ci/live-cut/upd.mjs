// The update from inside the application while files are edited. node upd.mjs <exe> <installer> <before> <after> <fileA> <fileB> <out>
import { spawn } from "node:child_process"
import * as fs from "node:fs"
import { createServer } from "node:http"
import { basename, dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
const [exe, installer, before, after, fileA, fileB, out] = process.argv.slice(2)
const { requestProbe } = await import(pathToFileURL(join(process.cwd(), "scripts/probe-client.mjs")).href)
const wait = ms => new Promise(r => setTimeout(r, ms))
const probe = async q => { const r = await requestProbe(q); if (!r.ok) throw new Error(JSON.stringify(q) + " -> " + JSON.stringify(r).slice(0, 300)); return r }
const shot = async n => { try { await probe({ cmd: "screenshot", path: join(out, n + ".png") }) } catch (e) { console.log("no shot", n, e.message) } }
const key = k => probe({ cmd: "keystroke", keys: k, key: k, name: k })
const results = []
const note = (name, ok, data = {}) => { results.push({ name, ok, ...data }); console.log(ok ? "PASS" : "FAIL", name, JSON.stringify(data)); fs.writeFileSync(join(out, "results.json"), JSON.stringify(results, null, 1)) }
const until = async (f, ms) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await f()) return true } catch {} await wait(400) } return false }
const version = async () => (await probe({ cmd: "ping" })).version
const read = f => fs.readFileSync(f, "utf8")
const size = fs.statSync(installer).size
let slow = true, requests = 0, sent = 0, finished = 0
const server = createServer((req, res) => {
  if (req.url === "/latest.json") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ version: after, url: origin + "/" + basename(installer) })) }
  requests++; sent = 0
  res.writeHead(200, { "Content-Length": size, "Content-Type": "application/octet-stream" })
  const file = fs.openSync(installer, "r"), part = Buffer.alloc(1 << 20)
  const next = () => {
    const n = fs.readSync(file, part, 0, part.length, sent)
    if (!n) { fs.closeSync(file); finished++; return res.end() }
    sent += n
    res.write(Buffer.from(part.subarray(0, n)), () => (slow ? setTimeout(next, 300) : next()))
  }
  next()
})
await new Promise(r => server.listen(0, "127.0.0.1", r))
const origin = "http://127.0.0.1:" + server.address().port
const env = { ...process.env, KAMIN_GPUI_UPDATE_URL: origin + "/latest.json" }
const app = spawn(exe, ["--do-not-de-elevate"], { cwd: dirname(exe), stdio: "ignore", detached: true, env })
app.unref()
note("old version runs", await until(async () => (await version()) === before, 90000), { before })
await wait(14000)
const pill = async () => { const { bounds } = await probe({ cmd: "metric", id: "status-bar" }); await probe({ cmd: "click", x: bounds.x + bounds.w - 40, y: bounds.y + bounds.h / 2 }) }
const edit = async (session, file, text) => {
  await probe({ cmd: "emit", kind: "activateSession", id: session }); await wait(2500)
  await probe({ cmd: "emit", kind: "openFile", name: file }); await wait(2000)
  const { regions } = await probe({ cmd: "tree" }), box = regions["file-viewer-wrapper"]
  await probe({ cmd: "click", x: box.x + 80, y: box.y + 97 }); await wait(500)
  await key("ctrl-end"); await wait(300)
  await probe({ cmd: "type", text }); await wait(1500)
  const mark = () => fs.readdirSync(join(process.env.LOCALAPPDATA, "kaminide-gpui-dev", "data")).filter(n => n.startsWith("editors")).some(n => fs.readFileSync(join(process.env.LOCALAPPDATA, "kaminide-gpui-dev", "data", n), "utf8").includes(text))
  note("the edit is in the journal of drafts: " + text, await until(mark, 8000))
}
await shot("1-offered")
await pill()
note("download started", await until(() => requests === 1, 15000), { requests })
await edit("ed-a1", fileA, "DRAFT-ALPHA"); await shot("2-edit-a")
await edit("ed-b1", fileB, "DRAFT-BETA"); await shot("3-edit-b")
note("both files edited before the download ended", finished === 0, { sentMB: Math.round(sent / 1048576), ofMB: Math.round(size / 1048576) })
await until(() => finished === 1, 180000); await wait(6000)
await shot("4-paused")
note("the update waited", (await version()) === before && app.exitCode === null, { version: await version() })
note("disk still holds the old text", read(fileA) === "ALPHA\n" && read(fileB) === "BETA\n", { a: read(fileA), b: read(fileB) })
await probe({ cmd: "emit", kind: "activateSession", id: "ed-a1" }); await wait(2500); await shot("5-text-a")
await pill(); await wait(1500); await shot("6-save-first")
note("no second download while a file is unsaved", requests === 1, { requests })
await key("ctrl-s"); await wait(300)
const save = async (session, file, want) => {
  await probe({ cmd: "emit", kind: "activateSession", id: session }); await wait(2500)
  const { regions } = await probe({ cmd: "tree" }), box = regions["file-viewer-wrapper"]
  await probe({ cmd: "click", x: box.x + 80, y: box.y + 97 }); await wait(400); await key("ctrl-s")
  return until(() => read(file).includes(want), 8000)
}
const a = await save("ed-a1", fileA, "DRAFT-ALPHA"), b = await save("ed-b1", fileB, "DRAFT-BETA")
note("both texts are saved whole", a && b && read(fileA).trimEnd() === "ALPHA\nDRAFT-ALPHA" && read(fileB).trimEnd() === "BETA\nDRAFT-BETA", { a: read(fileA), b: read(fileB) })
slow = false; await shot("7-saved")
await pill()
note("download again", await until(() => requests === 2, 15000), { requests })
note("new version runs", await until(async () => (await version()) === after, 200000), { version: await version().catch(e => e.message) })
await wait(15000); await shot("8-after")
await probe({ cmd: "emit", kind: "activateSession", id: "ed-a1" }).catch(() => {}); await wait(3000); await shot("9-after-a")
note("texts after the update", read(fileA).includes("DRAFT-ALPHA") && read(fileB).includes("DRAFT-BETA"), { a: read(fileA), b: read(fileB) })
server.close(); server.closeAllConnections()
console.log("done", results.filter(r => r.ok).length, "of", results.length)
process.exit(results.every(r => r.ok) ? 0 : 1)