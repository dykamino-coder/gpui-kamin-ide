# Bounded copy: why Bridge does not use `fs.copyFile` on live files

## Observation (Node 26.15.0, libuv 1.52.1, Linux)

`fs.copyFile` / `fs.promises.copyFile` never finishes when its source file
shrinks while the copy is running. libuv's `uv_fs_copyfile` copies toward the
size it read at the start. After a truncation the kernel copy returns 0 bytes
at the new end of the file, and the loop retries forever:

- the async form keeps one libuv worker thread at 100% CPU, and its promise
  never settles;
- the sync form would do the same on the main thread, freezing the server.

The target ends up holding exactly the truncated size. Windows (`CopyFileW`)
was not affected in our runs.

Standalone reproduction (no Bridge code). Write a 64 MiB file, start
`fsp.copyFile(src, dst)`, and call `fs.truncateSync(src, size / 2)` from
`setImmediate`. Wait 5 s. In `node:26.15.0-bookworm-slim` with `--cpus 1`,
4 of 5 runs hung. The same loop using `copyBounded` hung 0 of 5.

```js
import fs from 'node:fs'
import fsp from 'node:fs/promises'
const size = 64 * 1024 * 1024
fs.writeFileSync('/tmp/src', Buffer.alloc(size, 0x61))
const copy = fsp.copyFile('/tmp/src', '/tmp/dst').then(() => 'settled')
setImmediate(() => fs.truncateSync('/tmp/src', size / 2))
console.log(await Promise.race([copy, new Promise((r) => setTimeout(() => r('HUNG'), 5000))]))
```

## How it hit Bridge (SLEEP-MODE-182)

1. A Claude mode change restarted the CLI.
2. The finalize step archived the live transcript with `copyFile`.
3. About 15 ms later, the resume repair truncated that same transcript to
   drop Bridge's own model-switch marker.

The copy never ended, so it held the conversation's archive lock. The restart,
and every later Reconnect of that chat, waited behind it until the server
restarted.

## Rule

A file whose writer is not the copier is copied with `copyBounded` /
`copyBoundedSync` (`bounded-copy.ts`). This covers live transcripts, CLI
journals and their sidecars. The copy reads at most the size present at the
start and stops at EOF; the caller's own checks decide whether a short copy is
usable. A plain `copyFile` remains fine for files that only the copying code
path writes, under the same lock: archive versions, archived tips restored
under the archive lock, and synced configuration under the token sync lock.

Not reported upstream (project decision); re-check when Node or libuv is
upgraded.
