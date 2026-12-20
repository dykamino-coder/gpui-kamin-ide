import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { raw } from './browser.mjs'
import { poll } from './resources.mjs'
import { check } from './report.mjs'

async function subscribe(page, dir, file) {
  await page.evaluate(async ({ dir, file }) => {
    const b = window.kaminBridge
    const seen = window.__watchEvidence = { paths: [], texts: [] }
    const tree = b.onFileTreeChange(e => {
      if (e.root === dir && e.changedDir === dir && e.changedPath) seen.paths.push(e.changedPath)
    })
    const viewer = b.onFileViewerExternalChange(e => {
      if (e.path === file && Number.isFinite(e.mtimeMs)) seen.texts.push(e.content)
    })
    seen.stop = () => { tree(); viewer() }
    b.fileTreeWatch(dir)
    b.fileViewerWatch(file)
    await b.fileTreeListDir(dir)
  }, { dir, file })
}

async function unsubscribe(page, dir, file) {
  await page.evaluate(async ({ dir, file }) => {
    const b = window.kaminBridge
    b.fileViewerUnwatch(file)
    b.fileTreeUnwatch(dir)
    await b.fileTreeListDir(dir)
  }, { dir, file })
}

async function observed(page, path, text) {
  return page.evaluate(({ path, text }) => {
    const { paths, texts } = window.__watchEvidence
    return { tree: paths.includes(path), file: texts.includes(text) }
  }, { path, text })
}

// Real browser SDK and host filesystem, without an explorer UI. One page
// stays subscribed as a positive control for the other page's unwatch.
export async function verifyFileServices(owned, first, second) {
  const dir = '/workspace/files-' + randomUUID()
  const create = path => raw(first, 'invoke', 'file-tree:create-dir', path)
  const made = await create(dir)
  check(made.created && made.path === dir && Number.isFinite(made.mtimeMs) &&
    (await create(dir)).created === false, 'FILE_DIRECTORY')
  const file = dir + '/текст.txt'
  const text = 'Строка 🙂\r\n'
  const written = await raw(first, 'fileViewerWrite', file, text)
  const original = await raw(second, 'fileViewerRead', file)
  check(written.size === Buffer.byteLength(text) && isDeepStrictEqual(original, { ...written, content: text }) &&
    await owned.read(file) === text, 'FILE_UTF8')
  const binary = dir + '/raw.bin'
  const bytes = [0, 255, 128, 13]
  await owned.exec("require('fs').writeFileSync(" + JSON.stringify(binary) + ", Buffer.from(" + JSON.stringify(bytes) + "))")
  const data = await raw(first, 'fileViewerReadBinary', binary)
  check(data.size === bytes.length && Buffer.from(data.base64, 'base64').equals(Buffer.from(bytes)), 'FILE_BINARY')
  const moved = dir + '/renamed.bin'
  const renamed = await raw(second, 'fileTreeRename', binary, moved)
  check(await raw(first, 'pathExists', moved) === true && await raw(second, 'pathExists', binary) === false,
    'FILE_PATH_EXISTS')
  const rows = await raw(first, 'fileTreeListDir', dir)
  check(!rows.some(r => r.path === binary) && rows.some(r => r.path === moved && !r.isDir &&
    r.size === bytes.length && r.mtimeMs === renamed.mtimeMs) &&
    (await raw(first, 'fileViewerReadBinary', moved)).base64 === data.base64, 'FILE_RENAME')

  const pages = [first, second]
  try {
    for (const page of pages) await subscribe(page, dir, file)
    const publish = async (round, recipients) => {
      const path = dir + '/external-' + round
      const text = 'external-' + round
      await owned.write(path, text)
      await owned.write(file, text)
      for (const page of recipients) await poll(async () => {
        const seen = await observed(page, path, text)
        return seen.tree && seen.file
      }, { code: 'FILE_WATCH' })
      return { path, text }
    }
    await publish(1, pages)
    const rejected = await raw(second, 'fileViewerWrite', file, 'stale', original).then(() => false,
      error => error.message.includes('File changed since read'))
    check(rejected && await owned.read(file) === 'external-1', 'FILE_STALE_SAVE')
    await unsubscribe(first, dir, file)
    const sent = await publish(2, [second])
    // The next independently observed refresh also drains the debounce window.
    await publish(3, [second])
    const seen = await observed(first, sent.path, sent.text)
    check(!seen.tree && !seen.file, 'FILE_UNWATCH')
  } finally {
    for (const page of pages) {
      await unsubscribe(page, dir, file)
      await page.evaluate(() => { window.__watchEvidence?.stop(); delete window.__watchEvidence })
    }
  }
}
