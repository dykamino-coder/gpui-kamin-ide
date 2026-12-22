import { deflateRawSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { githubExecutable, installGitHubMcp } from './github-preset'

function archive(name: string, bytes: Buffer) {
  const entry = Buffer.from(name)
  const data = deflateRawSync(bytes)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(entry.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50)
  directory.writeUInt16LE(8, 10)
  directory.writeUInt32LE(data.length, 20)
  directory.writeUInt32LE(bytes.length, 24)
  directory.writeUInt16LE(entry.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(local.length + entry.length + data.length, 16)
  return Buffer.concat([local, entry, data, directory, entry, end])
}

it('extracts the expected binary and rejects missing or invalid executables', () => {
  const image = Buffer.from('MZfixture')
  const exe = 'github-mcp-server.exe'
  expect(githubExecutable(archive(exe, image))).toEqual(image)
  expect(() => githubExecutable(archive('other.exe', image))).toThrow()
  expect(() => githubExecutable(archive(exe, Buffer.from('invalid')))).toThrow()
  expect(() => githubExecutable(Buffer.alloc(0))).toThrow()
})

it('shares concurrent downloads, rejects untrusted data before writing and allows retry', async () => {
  const get = vi.fn()
    .mockResolvedValueOnce(new Response(new Uint8Array(10046136)))
    .mockRejectedValueOnce(new Error('network failure'))
    .mockResolvedValueOnce(new Response('no', { status: 403 }))
  vi.stubGlobal('process', Object.create(process, {
    platform: { value: 'win32' }, arch: { value: 'x64' },
  }))
  vi.stubGlobal('fetch', get)
  try {
    const first = installGitHubMcp()
    expect(installGitHubMcp()).toBe(first)
    await expect(first).rejects.toThrow('checksum mismatch')
    expect(get).toHaveBeenCalledTimes(1)
    await expect(installGitHubMcp()).rejects.toThrow('release-assets.githubusercontent.com')
    await expect(installGitHubMcp()).rejects.toThrow('HTTP 403')
    expect(get).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
})
