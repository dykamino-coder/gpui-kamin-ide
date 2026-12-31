import { Button } from '../ui/Button'
import { keepChatWriter } from '../../lib/chat-focus'
import { hasImageDataPrefix } from '@kamin/bridge-contracts/workspace-draft'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { createPortal } from 'preact/compat'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import './chat-image.css'

type Picture = { src: string; alt: string }

function ImageDialog({ src, alt, close }: Picture & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(false)
  useEscapeLayer(true, escapePriority.dialog, close, () => dialog.current)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  return createPortal(
    <dialog class="chat-image-dialog" ref={dialog} aria-label={alt} onCancel={close}
      onClick={e => { if (e.target === e.currentTarget || e.target === viewport.current) close() }}>
      <Button size="icon" class="chat-image-close" aria-label="Close image" onClick={close}>
        <i class="fas fa-xmark" aria-hidden="true" />
      </Button>
      <div class="chat-image-viewport" ref={viewport}>
        <Button size="bare" class="chat-image-zoom" aria-label={zoom ? 'Fit image' : 'View actual size'}
          aria-pressed={zoom} onClick={() => setZoom(!zoom)}>
          <img src={src} alt={alt} />
        </Button>
      </div>
    </dialog>, document.body)
}

export function ChatImage({ src, alt, onOpen }: Picture & { onOpen?: (open: boolean) => void }) {
  const [open, setOpen] = useState(false)
  function toggle(value: boolean) {
    setOpen(value)
    onOpen?.(value)
  }
  const [broken, setBroken] = useState<string>()
  if (!hasImageDataPrefix(src) || broken === src) return <span>{alt} (unavailable)</span>
  return <>
    <Button size="bare" class="chat-image-thumb" aria-label={'Open image: ' + alt} aria-haspopup="dialog" onMouseDown={keepChatWriter} onClick={e => { e.stopPropagation(); toggle(true) }}>
      <img loading="lazy" decoding="async" src={src} alt={alt} onError={() => setBroken(src)} />
    </Button>
    {open && <ImageDialog src={src} alt={alt} close={() => toggle(false)} />}
  </>
}
