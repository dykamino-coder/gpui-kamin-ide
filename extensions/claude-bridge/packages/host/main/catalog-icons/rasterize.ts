//! Один декодер на хост. Очередь ограничена, при зависании текущий экземпляр уничтожается.
import { Worker } from 'node:worker_threads'
import { createRequire } from 'node:module'
import path from 'node:path'

declare const CATALOG_DECODER: string[] | undefined

// Замкнутая функция без импортов из хоста. Пользовательские данные идут только через postMessage.
function decoder() {
  const { parentPort: port, workerData } = require('node:worker_threads')
  const [js, wasm] = workerData.packed
    ? workerData.packed.map((data: string) => require('node:zlib').gunzipSync(Buffer.from(data, 'base64')))
    : workerData.files.map((file: string) => require('node:fs').readFileSync(file))
  const library = { exports: {} as any }
  new Function('module', 'exports', 'require', js.toString())(library, library.exports, require)
  const { initWasm, Resvg } = library.exports
  const side = 80
  function draw(bytes: Uint8Array, mime: string) {
    // Встроенная картинка проходит тот же декодер, что вектор. Пустой результат
    // (в том числе отвергнутый декодером растр) уступает следующему кандидату.
    const input = mime === 'image/svg+xml' ? bytes :
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="80" height="80">' +
      '<image width="80" height="80" xlink:href="data:' + mime + ';base64,' + Buffer.from(bytes).toString('base64') + '"/></svg>'
    const measure = new Resvg(input)
    const extent = Math.max(measure.width, measure.height)
    measure.free()
    if (!Number.isFinite(extent) || extent <= 0 || extent > 4096) return null
    const svg = new Resvg(input, { fitTo: { mode: 'zoom', value: side / extent } })
    try {
      const result = svg.render()
      try {
        if (result.width > side || result.height > side || !result.pixels.some((v: number, i: number) => i % 4 === 3 && v)) return null
        const png = result.asPng()
        return png.length <= 32768 ? 'data:image/png;base64,' + Buffer.from(png).toString('base64') : null
      } finally { result.free() }
    } finally { svg.free() }
  }
  // Лимит V8 не действует на линейную память Wasm. В закреплённом resvg
  // одна память без максимума. Задаём 1024 страницы (64 МиБ) перед компиляцией.
  function bounded(module: Buffer) {
    let offset = 8
    while (offset < module.length) {
      const start = offset
      const section = module[offset++]
      let length = 0
      for (let shift = 0; shift <= 28; shift += 7) {
        const byte = module[offset++]!
        length |= (byte & 127) << shift
        if (byte < 128) break
      }
      if (section === 5) {
        const [count, flags, min] = module.subarray(offset, offset + length)
        if (length !== 3 || count !== 1 || flags !== 0 || !min || min >= 128) break
        const memory = Buffer.from([5, 5, 1, 1, min, 128, 8])
        return Buffer.concat([module.subarray(0, start), memory, module.subarray(offset + length)])
      }
      offset += length
    }
    throw new Error('Unexpected resvg memory declaration')
  }
  void initWasm(bounded(wasm)).then(() => {
    port.on('message', ({ bytes, type }: { bytes: Uint8Array; type: string }) => {
      try { port.postMessage(draw(bytes, type)) } catch { port.postMessage(null) }
    })
    port.postMessage('ready')
  })
}

interface Job { bytes: Buffer; type: string; resolve: (url: string | null) => void }
const queue: Job[] = []
let worker: Worker | undefined
let current: Job | undefined
let deadline: NodeJS.Timeout | undefined
let idle: NodeJS.Timeout | undefined
let starting = false

function stop() {
  clearTimeout(deadline)
  clearTimeout(idle)
  const old = worker
  worker = undefined
  starting = false
  void old?.terminate()
  const job = current ?? queue.shift()
  current = undefined
  job?.resolve(null)
  pump()
}

function start() {
  const resolve = createRequire(typeof __filename === 'string' && __filename.endsWith('.cjs') && path.isAbsolute(__filename)
    ? __filename : path.join(process.cwd(), 'package.json')).resolve
  const packed = typeof CATALOG_DECODER === 'undefined' ? undefined : CATALOG_DECODER
  const files = packed ? undefined : [resolve('@resvg/resvg-wasm'), resolve('@resvg/resvg-wasm/index_bg.wasm')]
  const instance = worker = new Worker('(' + decoder.toString() + ')()', {
    eval: true, workerData: { packed, files }, resourceLimits: { maxOldGenerationSizeMb: 32, stackSizeMb: 2 },
  })
  starting = true
  deadline = setTimeout(stop, 5000)
  instance.on('message', value => {
    if (instance !== worker) return
    clearTimeout(deadline)
    starting = false
    current?.resolve(value)
    current = undefined
    pump()
  })
  const failed = () => { if (instance === worker) stop() }
  instance.on('error', failed)
  instance.on('exit', failed)
}

function pump() {
  if (starting || current) return
  clearTimeout(idle)
  if (!queue.length) {
    if (worker) {
      worker.unref()
      idle = setTimeout(stop, 30_000).unref()
    }
    return
  }
  if (!worker) {
    try { start() } catch { stop() }
    return
  }
  worker.ref()
  current = queue.shift()!
  deadline = setTimeout(stop, 250)
  worker.postMessage({ bytes: current.bytes, type: current.type })
}

export function rasterize(bytes: Buffer, type: string): Promise<string | null> {
  if (queue.length >= 16) return Promise.resolve(null)
  return new Promise(resolve => {
    queue.push({ bytes, type, resolve })
    pump()
  })
}
