import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

type Receive = (src: string | null) => void
type Read = { listeners: Set<Receive>; started: boolean }
type Queue = { active: number; reads: Map<string, Read> }

// A single upload can carry 16 MiB before base64 encoding. Bound IPC and
// verification work even if a whole batch of thumbnails enters the viewport.
const parallel = 3
const queues = new WeakMap<KaminBridgeApi, Queue>()

function drain(bridge: KaminBridgeApi, queue: Queue): void {
  for (const [file, read] of queue.reads) {
    if (queue.active >= parallel) return
    if (read.started) continue
    read.started = true
    queue.active++
    void load(bridge, queue, file, read)
  }
}

async function load(bridge: KaminBridgeApi, queue: Queue, file: string, read: Read): Promise<void> {
  let src: string | null = null
  try { src = await bridge.readUploadImage(file) } catch { /* unavailable: show the file name */ }
  queue.reads.delete(file)
  queue.active--
  drain(bridge, queue)
  for (const receive of read.listeners) receive(src)
}

// Share only pending work. Reopening a chat must validate the file again.
export function requestUploadImage(bridge: KaminBridgeApi, file: string, receive: Receive): () => void {
  let queue = queues.get(bridge)
  if (!queue) {
    queue = { active: 0, reads: new Map() }
    queues.set(bridge, queue)
  }
  let read = queue.reads.get(file)
  if (!read) {
    read = { listeners: new Set(), started: false }
    queue.reads.set(file, read)
  }
  read.listeners.add(receive)
  drain(bridge, queue)
  return () => {
    read.listeners.delete(receive)
    if (!read.started && !read.listeners.size) queue.reads.delete(file)
  }
}
