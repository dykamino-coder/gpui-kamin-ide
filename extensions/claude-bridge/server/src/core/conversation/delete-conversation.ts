import fs from 'node:fs'
import path from 'node:path'
import { forgetDigest } from '../engine/transcript-digest'
import { dropArchivedTranscript } from '../pty/transcript-archive'
import { unifiedLogPath } from './conversation-ref'
import { forgetManifest, manifestLayout } from './manifest'
import { slugDirOf, transcriptIdOf, transcriptPathOf } from './native-paths'
import { skippedLinesPath } from './skipped-lines'
import { UnifiedLog } from './unified-log'

/** Explicit deletion: every segment's directory, native transcripts and
 *  archives go with the conversation. A directory where `/clear` started
 *  another chat stays for that chat. `owned` guards what may be removed. */
export function deleteConversationFiles(dir: string, owned: (settingsDir: string) => boolean): void {
  const manifest = manifestLayout(dir)
  if (!manifest) return
  for (const segment of manifest.segments)
    for (const id of [segment.nativeId, ...(segment.previousNativeIds ?? [])]) {
      if (!id) continue
      dropArchivedTranscript(id)
      const file = transcriptPathOf(segment.settingsDir, id)
      fs.rmSync(file, { force: true })
      forgetDigest(file)
      fs.rmSync(path.join(slugDirOf(segment.settingsDir), id), { recursive: true, force: true })
    }
  for (const { settingsDir } of manifest.segments)
    if (settingsDir !== dir && owned(settingsDir) && !holdsTranscript(settingsDir))
      fs.rmSync(settingsDir, { recursive: true, force: true })
  fs.rmSync(unifiedLogPath(manifest), { force: true })
  fs.rmSync(skippedLinesPath(unifiedLogPath(manifest)), { force: true })
  UnifiedLog.invalidate(unifiedLogPath(manifest))
  forgetDigest(unifiedLogPath(manifest))
  dropArchivedTranscript(manifest.id)
  forgetManifest(dir)
}

function holdsTranscript(settingsDir: string): boolean {
  const slugDir = slugDirOf(settingsDir)
  return fs.existsSync(slugDir) && fs.readdirSync(slugDir).some(transcriptIdOf)
}
