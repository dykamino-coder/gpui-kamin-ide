// GitHub publishes Windows binaries. Only the explicit Add Connector action
// can install one. Persist its real path so Claude Code can launch it too.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { bridgeStatePath } from '../bridge-state'

import { downloadGithubArchive, githubVersion, githubProxy } from './transports/github-release'

const executable = 'github-mcp-server.exe'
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

async function install(proxy: ReturnType<typeof githubProxy>, mirror: string | null): Promise<string> {
  const arch = process.arch
  if (process.platform !== 'win32' || (arch !== 'x64' && arch !== 'arm64' && arch !== 'ia32'))
    throw new Error('The GitHub MCP preset requires Windows x64, ARM64 or x86')
  const image = githubExecutable(await downloadGithubArchive(arch, proxy, mirror))
  const directory = bridgeStatePath('connectors', 'github', githubVersion, arch)
  await fs.mkdir(directory, { recursive: true })
  const target = path.join(directory, executable)
  const temp = path.join(directory, randomUUID() + '.tmp')
  try {
    await fs.writeFile(temp, image, { flag: 'wx' })
    try {
      await fs.link(temp, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (!(await fs.readFile(target)).equals(image)) throw new Error('Existing GitHub MCP binary differs from release')
    }
  } finally {
    await fs.rm(temp, { force: true })
  }
  return target
}

let pending: { mirror: string | null; proxy: ReturnType<typeof githubProxy>; result: Promise<string> } | undefined
export function installGitHubMcp(env?: Record<string, string>, mirror: string | null = null): Promise<string> {
  const proxy = githubProxy(env)
  if (pending) {
    if (pending.mirror !== mirror || pending.proxy.HTTPS_PROXY !== proxy.HTTPS_PROXY || pending.proxy.NO_PROXY !== proxy.NO_PROXY)
      return Promise.reject(new Error('A GitHub installation with different proxy or mirror settings is in progress. Retry when it finishes.'))
    return pending.result
  }
  const result = install(proxy, mirror).finally(() => { pending = undefined })
  pending = { proxy, mirror, result }
  return result
}
