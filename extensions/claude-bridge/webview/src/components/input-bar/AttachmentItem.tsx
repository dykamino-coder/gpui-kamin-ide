import { FOLDER_EXT } from '../../lib/attach-folder'
import { VerifiedUpload } from '../common/VerifiedUpload'
import { isUploadedImage } from '@kamin/bridge-client/composer'
import { ChatImage } from '../common/ChatImage'
import { attachmentLabel } from '@kamin/bridge-contracts/workspace-draft'
import type { JSX } from 'preact'
import type { FileAttachment } from '../../signals/ui'
import { AttachmentRemoveButton } from './AttachmentRemoveButton'

const EXT_ICONS: Record<string, string> = {
  [FOLDER_EXT]: 'fa-folder',
  pdf: 'fa-file-pdf', doc: 'fa-file-word', docx: 'fa-file-word',
  xls: 'fa-file-excel', xlsx: 'fa-file-excel', csv: 'fa-file-csv',
  txt: 'fa-file-lines', md: 'fa-file-lines', log: 'fa-file-lines',
  json: 'fa-file-code', xml: 'fa-file-code', yaml: 'fa-file-code', yml: 'fa-file-code',
  js: 'fa-file-code', ts: 'fa-file-code', tsx: 'fa-file-code', jsx: 'fa-file-code',
  py: 'fa-file-code', rs: 'fa-file-code', go: 'fa-file-code', java: 'fa-file-code',
  html: 'fa-file-code', css: 'fa-file-code', scss: 'fa-file-code',
  zip: 'fa-file-zipper', tar: 'fa-file-zipper', gz: 'fa-file-zipper',
}

interface AttachmentItemProps {
  attachment: FileAttachment
  onRemove: () => void
}

export function AttachmentItem({ attachment, onRemove }: AttachmentItemProps): JSX.Element {
  // Its name, never its path on this machine.
  const label = attachmentLabel(attachment)
  return (
    <div class="attachment-item" data-tooltip={label}>
      {attachment.dataUri ? (
        <ChatImage src={attachment.dataUri} alt={label} />
      ) : isUploadedImage(attachment.path) ? (
        <VerifiedUpload key={attachment.path} file={attachment.path} alt={label} />
      ) : (
        <div class="attachment-label">
          <i class={`fas ${EXT_ICONS[attachment.ext] || 'fa-file'}`} />
          <span>
            {label}
          </span>
        </div>
      )}
      <AttachmentRemoveButton onClick={onRemove} />
    </div>
  )
}
