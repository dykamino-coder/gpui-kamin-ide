// GitHub publishes Windows binaries. Only the explicit Add Connector action
// can install one. Persist its real path so Claude Code can launch it too.
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { bridgeStatePath } from '../bridge-state'

const version = '2.4.1'
const executable = 'github-mcp-server.exe'
const releases = {
  arm64: {
    file: 'github-mcp-server_Windows_arm64.zip',
    size: 9057507,
    digest: '9f6a832917c337c781418643ff53ff4782dd2bc99e319c4d32c24d80f2cd5020',
  },
  ia32: {
    file: 'github-mcp-server_Windows_i386.zip',
    size: 9745060,
    digest: '82d78c248ad4480c833ee00309afc03e6e65414abc30bf3396eba457e4f50c6c',
  },
  x64: {
    file: 'github-mcp-server_Windows_x86_64.zip',
    size: 10046136,
    digest: 'afd67ae06e307298d63335ff9621d2294e50bcdd05acf96f2437686593c87c99',
  },
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// Only called after checking the pinned digest. Read just the executable;
// no archive member name is ever used as a filesystem path.
export function githubExecutable(zip: Buffer): Buffer {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (end < 0) throw new Error('Invalid GitHub MCP archive')
  const entries = zip.readUInt16LE(end + 10)
  let offset = zip.readUInt32LE(end + 16)
  for (let i = 0; i < entries; i++) {
    if (zip.readUInt32LE(offset) !== 0x02014b50) break
    const nameSize = zip.readUInt16LE(offset + 28)
    const name = zip.toString('utf8', offset + 46, offset + 46 + nameSize)
    if (path.posix.basename(name) === executable) {
      const local = zip.readUInt32LE(offset + 42)
      const method = zip.readUInt16LE(offset + 10)
      if (zip.readUInt32LE(local) !== 0x04034b50 || (method !== 8 && method !== 0)) break
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const bytes = zip.subarray(start, start + zip.readUInt32LE(offset + 20))
      const image = method === 8 ? inflateRawSync(bytes, { maxOutputLength: 128 * 1024 * 1024 }) : bytes
      if (image.length !== zip.readUInt32LE(offset + 24) || image.toString('ascii', 0, 2) !== 'MZ') break
      return image
    }
    offset += 46 + nameSize + zip.readUInt16LE(offset + 30) + zip.readUInt16LE(offset + 32)
  }
  throw new Error('GitHub MCP executable missing or damaged')
}

async function download(asset: typeof releases[keyof typeof releases]): Promise<Buffer> {
  const url = 'https://github.com/github/github-mcp-server/releases/download/v' + version + '/' + asset.file
  const response = await fetch(url, { signal: AbortSignal.timeout(90_000) }).catch(() => {
    throw new Error('GitHub MCP download failed. Check access to github.com and release-assets.githubusercontent.com and retry.')
  })
  if (!response.ok || !response.body) throw new Error('GitHub MCP download failed: HTTP ' + response.status)
  const reader = response.body.getReader()
  const zip = Buffer.alloc(asset.size)
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value.length > zip.length - offset) throw new Error('GitHub MCP archive too large')
      zip.set(value, offset)
      offset += value.length
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (offset !== asset.size || sha256(zip) !== asset.digest) throw new Error('GitHub MCP checksum mismatch')
  return githubExecutable(zip)
}

async function install(): Promise<string> {
  const arch = process.arch
  if (process.platform !== 'win32' || (arch !== 'x64' && arch !== 'arm64' && arch !== 'ia32'))
    throw new Error('The GitHub MCP preset requires Windows x64, ARM64 or x86')
  const image = await download(releases[arch])
  const directory = bridgeStatePath('connectors', 'github', version, arch)
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, executable)
  const temp = path.join(directory, randomUUID() + '.tmp')
  await fs.writeFile(temp, image, { flag: 'wx' })
  try {
    try {
      await fs.link(temp, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!(await fs.readFile(target)).equals(image)) throw new Error('Existing GitHub MCP binary differs from release')
    }
  } finally {
    await fs.unlink(temp)
  }
  return target
}

let pending: Promise<string> | undefined
export function installGitHubMcp(): Promise<string> {
  return pending ??= install().finally(() => { pending = undefined })
}
