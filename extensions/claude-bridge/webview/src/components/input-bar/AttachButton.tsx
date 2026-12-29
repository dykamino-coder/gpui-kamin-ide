import { Button } from '../ui/Button'
import { ActionItem, ActionMenu } from '../dropdown/ActionMenu'
import { imageMime } from '@kamin/bridge-contracts/attachment-formats'
import type { JSX } from 'preact'
import { useBridge } from '../../hooks/useBridge'
import { captureDraftOwner, ownsDraft, startDraftOperation } from '../../lib/draft-owner'
import { useState } from 'preact/hooks'
import { isBrowserHost } from '../../lib/webview-api'
import { attachFolder, folderAttachment, pickedFolder } from '../../lib/attach-folder'
import { Dropdown } from '../dropdown/Dropdown'
import './attach-menu.css'

export function AttachButton(): JSX.Element {
  const bridge = useBridge()
  const [open, setOpen] = useState(false)

  function handleClick(): void {
    setOpen(false)
    const owner = captureDraftOwner()
    if (!owner) return
    startDraftOperation(owner, 'File selection', async (_id, signal) => {
      // Open file dialog for any file type. openFileDialog is the universal
      // picker; fall back to openImageDialog only if the bridge truly lacks it.
      const files: Array<{ path: string; name?: string; ext?: string; base64?: string; mimeType?: string; isImage?: boolean }> = bridge.openFileDialog
        ? await bridge.openFileDialog()
        : await bridge.openImageDialog()
      signal.throwIfAborted()
      const attachments = files.map(file => {
        const name = file.name || file.path.split(/[/\\]/).pop() || file.path
        const ext = file.ext ?? (name.includes('.') ? name.split('.').pop()!.toLowerCase() : '')
        const mime = file.mimeType || imageMime(name)
        const isImage = file.isImage ?? !!mime
        return {
          path: file.path, name, ext,
          dataUri: isImage && mime && file.base64 ? `data:${mime};base64,${file.base64}` : undefined,
        }
      })
      return { attachments }
    }, 'file-picker')
  }

  function chooseFolder() {
    setOpen(false)
    const owner = captureDraftOwner()
    if (!owner) return
    if (!isBrowserHost()) {
      startDraftOperation(owner, 'Folder selection', async () => {
        const path = await bridge.selectFolder()
        if (!path) return {}
        const name = path.split(/[\\/]/).filter(Boolean).pop() || path
        return { attachments: [folderAttachment(path, name)] }
      }, 'file-picker')
      return
    }
    const picker = document.createElement('input')
    picker.type = 'file'
    picker.webkitdirectory = true
    picker.onchange = () => {
      const files = Array.from(picker.files ?? [])
      if (!files.length || !ownsDraft(owner)) return
      attachFolder(bridge, pickedFolder(files), owner)
    }
    picker.click()
  }

  const trigger = (
    <Button size="icon" variant="ghost" class="attach-btn" data-tooltip="Attach files or folder" aria-label="Attach files or folder" aria-haspopup="menu" aria-expanded={open}>
      <i class="fas fa-paperclip" />
    </Button>
  )
  return (
    <Dropdown trigger={trigger} open={open} onToggle={() => setOpen(!open)}>
      {open && <ActionMenu label="Attach">
        <ActionItem icon="fas fa-file" onPick={handleClick}>Files</ActionItem>
        <ActionItem icon="fas fa-folder" onPick={chooseFolder}>Folder</ActionItem>
      </ActionMenu>}
    </Dropdown>
  )
}
