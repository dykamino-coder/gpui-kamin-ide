// A fixed place for the publisher's picture, with a readable local monogram.
import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { readIcon, whenVisible } from './catalog-images'
import styles from './CatalogIcon.module.css'

interface Props {
  name: string
  iconKey?: string
  pluginIconKey?: string
  pluginName?: string
  small?: boolean
  /** In its own plugin a child needs no monogram or inherited logo. */
  ownOnly?: boolean
  title?: string
}

function monogram(name: string) {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? []
  const first = Array.from(words[0] ?? '')
  const second = Array.from(words[1] ?? '')[0] ?? first[1] ?? ''
  return (first[0] ?? '·').toUpperCase() + second.toLowerCase()
}

export function CatalogIcon(props: Props) {
  return <Tile key={[props.iconKey, props.pluginIconKey].join(':')} {...props} />
}

function Tile({ name, iconKey, pluginIconKey, pluginName, small, title, ownOnly }: Props) {
  if (ownOnly) pluginIconKey = undefined
  const bridge = useBridge()
  const tile = useRef<HTMLSpanElement>(null)
  const [image, show] = useState<{ src: string; inherited: boolean }>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!failed) return
    const retry = setTimeout(() => fail(false), 60_000)
    return () => clearTimeout(retry)
  }, [failed])
  useEffect(() => {
    const key = failed ? undefined : iconKey
    if (!tile.current || (!key && !pluginIconKey) || !bridge?.getCatalogIcon) return
    return whenVisible(tile.current, async live => {
      const own = key && await readIcon(bridge, key)
      const src = own || (live() && pluginIconKey && await readIcon(bridge, pluginIconKey))
      if (live()) show(src ? { src, inherited: !own } : undefined)
    }, () => show(undefined))
  }, [bridge, iconKey, pluginIconKey, failed])

  const tooltip = image?.inherited ? 'Icon from ' + (pluginName || 'the plugin') : title || name
  return (
    <span ref={tile} class={small ? styles.small : styles.tile} title={tooltip} aria-hidden="true" data-letters={ownOnly ? undefined : monogram(name)}>
      {image && <img key={image.src} alt="" src={image.src} decoding="async" onError={() => {
        show(undefined)
        if (!image.inherited) fail(true)
      }} />}
    </span>
  )
}
