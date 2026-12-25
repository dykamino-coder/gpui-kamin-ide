// What every session start of a host carries, whatever the engine and the
// permissions: the user's base prompt, the external tools, the host's tool
// catalog and where this machine mirrors transcripts.
import { transcriptStorage } from './transcript-storage.js'

export function hostStartFields<Host>(
  basePrompt: string,
  externalTools: { name: string; description: string; inputSchema: Record<string, unknown> }[],
  host: Host | undefined,
) {
  // Where THIS machine mirrors the full transcript (uncapped, append-only). The
  // server embeds it in the CLI's system prompt so Claude, whose file tools run
  // on this machine, can read back its own history (incl. turns a /compact
  // dropped). Absolute, so it resolves regardless of the tool shell's cwd.
  const storage = transcriptStorage()
  const cacheDir = storage.cacheDirectory()
  const transcriptMirrorDir = cacheDir ? storage.join(cacheDir, 'transcripts') : undefined
  return {
    ...(basePrompt ? { basePrompt } : {}),
    ...(transcriptMirrorDir ? { transcriptMirrorDir } : {}),
    ...(externalTools.length > 0 ? { externalTools } : {}),
    ...(host ? { host } : {}),
  }
}