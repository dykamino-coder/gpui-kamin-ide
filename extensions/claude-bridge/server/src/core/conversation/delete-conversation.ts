import fs from 'node:fs'
import path from 'node:path'
import { forgetDigest } from '../engine/transcript-digest'
import { dropArchivedTranscript } from '../pty/transcript-archive'
import { unifiedLogPath } from './conversation-ref'
import { forgetManifest, manifestLayout } from './manifest'
import { slugDirOf, transcriptIdOf, transcriptPathOf } from './native-paths'
import { skippedLinesPath } from './skipped-lines'
import { UnifiedLog } from './unified-log'

type Layout = NonNullable<ReturnType<typeof manifestLayout>>
type Native = { dir: string; id: string }

/** Changing transcript files does not transfer ownership of earlier records. */
export function conversationFiles(layout: Layout): Native[] {
  const files = new Map<string, Native>()
  const add = (dir: string, id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id))
      throw new Error('Invalid conversation id in manifest')
    const resolved = path.resolve(dir)
    files.set(resolved + '\0' + id, { dir: resolved, id })
  }
  add(layout.dir, layout.id)
  for (const segment of layout.segments) {
    if (segment.nativeId) add(segment.settingsDir, segment.nativeId)
    if (segment.previousNativeIds !== undefined && !Array.isArray(segment.previousNativeIds))
      throw new Error('Invalid conversation lineage')
    for (const id of segment.previousNativeIds ?? []) add(segment.settingsDir, id)
  }
  return [...files.values()]
}

/** Explicit deletion: every segment's directory, native transcripts and
 *  archives go with the conversation. A directory where `/clear` started
 *  another chat stays for that chat. `owned` guards what may be removed. */
export function deleteConversationFiles(
  dir: string,
  owned: (settingsDir: string) => boolean,
  files?: readonly Native[],
  skippedDirs: ReadonlySet<string> = new Set(),
  archives?: ReadonlyMap<string, ReadonlySet<string>>,
): void {
  const manifest = manifestLayout(dir)
  if (!manifest) return
  for (const { dir: folder, id } of files ?? conversationFiles(manifest)) {
    if (!owned(folder) || (id === manifest.id && folder === path.resolve(dir))) continue
    dropArchivedTranscript(id, archives?.get(id) ?? new Set([path.basename(slugDirOf(folder))]))
    const file = transcriptPathOf(folder, id)
    fs.rmSync(file, { force: true })
    forgetDigest(file)
    fs.rmSync(path.join(slugDirOf(folder), id), { recursive: true, force: true })
  }
  for (const { settingsDir } of manifest.segments)
    if (
      path.resolve(settingsDir) !== path.resolve(dir) &&
      !skippedDirs.has(path.resolve(settingsDir)) &&
      owned(settingsDir) &&
      !holdsTranscript(settingsDir)
    )
      fs.rmSync(settingsDir, { recursive: true, force: true })
  fs.rmSync(unifiedLogPath(manifest), { force: true })
  fs.rmSync(skippedLinesPath(unifiedLogPath(manifest)), { force: true })
  UnifiedLog.invalidate(unifiedLogPath(manifest))
  forgetDigest(unifiedLogPath(manifest))
  if (owned(dir))
    dropArchivedTranscript(manifest.id, archives?.get(manifest.id) ?? new Set([path.basename(slugDirOf(dir))]))
  forgetManifest(dir)
}

function holdsTranscript(settingsDir: string): boolean {
  const slugDir = slugDirOf(settingsDir)
  return fs.existsSync(slugDir) && fs.readdirSync(slugDir).some(transcriptIdOf)
}
