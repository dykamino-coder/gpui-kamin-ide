import path from 'node:path'
import { activeSegment, loadManifest, type ConversationSegment } from './manifest'
import { slugDirOf } from './native-paths'

/** Every engine of a chat writes its sub-agent journals under its own native
 *  session: the folders of a conversation are one per native session it ran. */
const subagentsDir = (segment: Pick<ConversationSegment, 'settingsDir'>, nativeId: string): string =>
  path.join(slugDirOf(segment.settingsDir), nativeId, 'subagents')

/** Where the running segment's sub-agent transcripts are (the Agents reader). */
export function segmentSubagentsDir(ref: { dir: string }): string | null {
  const manifest = loadManifest(ref.dir)
  const segment = manifest ? activeSegment(manifest) : null
  return segment?.nativeId ? subagentsDir(segment, segment.nativeId) : null
}

/** The sub-agent folders of every segment of the chat, oldest first, the
 *  running one included (the child index): a switch keeps earlier children. */
export function conversationSubagentsDirs(ref: { dir: string }): string[] {
  const manifest = loadManifest(ref.dir)
  const dirs = new Set<string>()
  for (const segment of manifest?.segments ?? [])
    for (const id of [...(segment.previousNativeIds ?? []), segment.nativeId])
      if (id) dirs.add(subagentsDir(segment, id))
  return [...dirs]
}
