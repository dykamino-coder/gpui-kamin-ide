// The icon and name of an attached file or folder: one look in the composer and in a sent message.
import './attachment-label.css'
import type { JSX } from 'preact'
import { FOLDER_EXT } from '../../lib/attach-folder'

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

export function AttachmentLabel({ name, ext }: { name: string; ext: string }): JSX.Element {
  return (
    <span class="attachment-label">
      <i class={`fas ${EXT_ICONS[ext] ?? 'fa-file'}`} aria-hidden="true" />
      <span>{name}</span>
    </span>
  )
}
