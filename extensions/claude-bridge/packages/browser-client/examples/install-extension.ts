// Installs a plugin or a skill on a workspace host from a script: a folder or a
// zip of this computer goes over the socket, as it does from a page. The host
// itself downloads a Git repository.
//
//   tsx examples/install-extension.ts https://studio.example <sign-in token> ./my-skill [--replace]
//   tsx examples/install-extension.ts https://studio.example <sign-in token> https://github.com/owner/repository
//
// The tests of the workspace host run installExtension() against a real host
// (workspace/test/extensions.test.ts).
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createBridgeClient, type BridgeClient, type BridgeSocketLike, type ExtensionChange, type InstallSource } from '../src/index'

/** A page has its session already; a script signs in and shows the cookie itself. */
export async function connect(origin: string, token: string): Promise<BridgeClient> {
  const answer = await fetch(`${origin}/auth/login`, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ token }),
  })
  const cookie = answer.headers.get('set-cookie')?.split(';')[0]
  if (!answer.ok || !cookie) throw new Error(`The host refused the sign-in (${answer.status}).`)
  const client = createBridgeClient({
    origin,
    // Node's own WebSocket takes headers; a browser sends the cookie by itself.
    createSocket: (url) => new WebSocket(url, { headers: { Origin: origin, Cookie: cookie } } as unknown as string[]) as BridgeSocketLike,
    fileViewIdentity: { get: () => undefined, set: () => {} },
  })
  await client.connect()
  return client
}

/** A page takes these from `<input type="file" webkitdirectory>` or from a zip the person picked. */
function sourceOf(place: string): InstallSource {
  if (place.startsWith('https://')) return { git: place }
  if (!fs.statSync(place).isDirectory()) return { zip: new Blob([fs.readFileSync(place)]), name: path.basename(place, '.zip') }
  const files = fs.readdirSync(place, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => {
    const file = path.join(entry.parentPath, entry.name)
    return { path: path.relative(place, file).split(path.sep).join('/'), data: new Blob([fs.readFileSync(file)]) }
  })
  return { files, name: path.basename(path.resolve(place)) }
}

export async function installExtension(client: BridgeClient, place: string, replace = false): Promise<ExtensionChange> {
  const change = await client.extensions.install(sourceOf(place), {
    replace,
    onProgress: ({ done, total }) => console.log(`${Math.floor(done / total * 100)}% is on the host`),
  })
  const { item, server } = change
  console.log(`${item?.id}: ${item?.enabled ? 'on' : 'off'}, server: ${server.state}${server.reason ? ` (${server.reason})` : ''}`)
  // What it lacks to work in full, for example hooks that wait for approval.
  for (const { text, fix } of item?.problems ?? []) console.log(`- ${text}${fix ? ` ${fix}` : ''}`)
  return change
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [origin, token, place, replace] = process.argv.slice(2)
  if (!origin || !token || !place) throw new Error('usage: install-extension.ts <origin> <sign-in token> <folder, zip or https address> [--replace]')
  const client = await connect(origin, token)
  try {
    await installExtension(client, place, replace === '--replace')
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'EXTENSION_EXISTS') throw error
    console.error(`${(error as Error).message.split(';')[0]}. Add --replace to put this in its place.`)
    process.exitCode = 1
  } finally {
    client.disconnect()
  }
}
