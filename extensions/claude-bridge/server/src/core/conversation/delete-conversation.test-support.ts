import { lockDeletion } from '../pty/archive-deletion'
import { conversationFiles, deleteConversationFiles } from './delete-conversation'
import { manifestLayout } from './manifest'

/** Exercise segment cleanup under the same archive locks as a session deletion. */
export async function deleteFromLayout(dir: string, owned: (folder: string) => boolean) {
  const files = conversationFiles(manifestLayout(dir)!).filter((file) => owned(file.dir))
  await lockDeletion(files, async ({ drop }) => deleteConversationFiles(dir, owned, files, new Set(), drop))
}
