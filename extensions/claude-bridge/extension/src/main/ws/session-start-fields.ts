// What every session start of this host carries, whatever the engine and the
// permissions: the user's base prompt, the external tools, the host's tool
// catalog and where this machine mirrors transcripts.
import path from 'path'
import type { HostToolCatalog } from '../mcp/host-declaration'

export function hostStartFields(
  basePrompt: string,
  externalTools: { name: string; description: string; inputSchema: Record<string, unknown> }[],
  host: HostToolCatalog['current'] | undefined,
) {
  // Where THIS machine mirrors the full transcript (uncapped, append-only). The
  // server embeds it in the CLI's system prompt so Claude, whose file tools run
  // on this machine, can read back its own history (incl. turns a /compact
  // dropped). Absolute, so it resolves regardless of the tool shell's cwd.
  const cacheDir = process.env.KAMIN_CACHE_DIR
  const transcriptMirrorDir = cacheDir ? path.join(cacheDir, 'transcripts') : undefined
  return {
    ...(basePrompt ? { basePrompt } : {}),
    ...(transcriptMirrorDir ? { transcriptMirrorDir } : {}),
    ...(externalTools.length > 0 ? { externalTools } : {}),
    ...(host ? { host } : {}),
  }
}
