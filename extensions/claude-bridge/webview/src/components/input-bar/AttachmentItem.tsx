import { VerifiedUpload } from '../common/VerifiedUpload'
import { isUploadedImage } from '@kamin/bridge-client/composer'
import { AttachmentLabel } from '../common/AttachmentLabel'
import { ChatImage } from '../common/ChatImage'
import { attachmentLabel } from '@kamin/bridge-contracts/workspace-draft'
import type { JSX } from 'preact'
import type { FileAttachment } from '../../signals/ui'
import { AttachmentRemoveButton } from './AttachmentRemoveButton'

interface AttachmentItemProps {
  attachment: FileAttachment
  onRemove: () => void
}

export function AttachmentItem({ attachment, onRemove }: AttachmentItemProps): JSX.Element {
  // Its name, never its path on this machine.
  const label = attachmentLabel(attachment)
  const uploaded = isUploadedImage(attachment.path)
  return (
    <div class={`attachment-item${uploaded ? ' attachment-picture' : ''}`} data-tooltip={label}>
      {attachment.dataUri ? (
        <ChatImage src={attachment.dataUri} alt={label} />
      ) : uploaded ? (
        <VerifiedUpload key={attachment.path} file={attachment.path} alt={label} reserved />
      ) : (
        <AttachmentLabel name={label} ext={attachment.ext} />
      )}
      <AttachmentRemoveButton onClick={onRemove} />
    </div>
  )
}
