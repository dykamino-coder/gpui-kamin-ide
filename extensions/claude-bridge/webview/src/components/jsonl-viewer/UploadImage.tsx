import { isFolderUploadPath, isUploadedImage } from '@kamin/bridge-client/composer'
import { FOLDER_EXT } from '../../lib/attach-folder'
import { AttachmentLabel } from '../common/AttachmentLabel'
import { HistoryImage } from './HistoryImage'
import type { AttachmentKind } from '@kamin/bridge-submissions'

export function UploadImage({ file, kind }: { file: string; kind?: AttachmentKind | undefined }) {
  const name = file.split(/[\\/]/).pop()!
  const folder = kind ? kind === 'folder' : isFolderUploadPath(file)
  if (folder || !isUploadedImage(file)) {
    const ext = folder ? FOLDER_EXT : (/\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '')
    return (
      <span class="user-attachment-chip" data-tooltip={name}>
        <AttachmentLabel name={folder ? `${name}/` : name} ext={ext} />
      </span>
    )
  }
  return <HistoryImage key={file} file={file} alt={name} />
}
