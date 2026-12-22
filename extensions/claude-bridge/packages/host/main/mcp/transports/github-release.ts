// Official Windows archives. Check length before accepting each chunk and
// authenticate the complete archive against the pinned release metadata.
import { createHash } from 'node:crypto'

export const githubVersion = '2.4.1'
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

export async function downloadGithubArchive(arch: keyof typeof releases): Promise<Buffer> {
  const asset = releases[arch]
  const url = 'https://github.com/github/github-mcp-server/releases/download/v' + githubVersion + '/' + asset.file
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
  return zip
}
