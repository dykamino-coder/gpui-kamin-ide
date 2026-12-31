import type { JSX } from 'preact'
import { useLayoutEffect, useRef } from 'preact/hooks'
import type { SlashCommand } from '../chat-header/slash-commands'
import { useChatPopup } from '../../hooks/useChatPopup'
import { SlashItem } from './SlashItem'

interface SlashAutocompleteProps {
  query: string
  matches: SlashCommand[]
  selectedIndex: number
  visible: boolean
  onSelect: (cmd: string) => void
  onHover: (index: number) => void
}

export function SlashAutocomplete({ visible, matches, selectedIndex, onSelect, onHover }: SlashAutocompleteProps): JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null)

  useChatPopup(visible, containerRef, 'composer')

  useLayoutEffect(() => {
    const container = containerRef.current
    if (!visible || !container) return
    if (selectedIndex <= 0) {
      container.scrollTop = 0
      return
    }
    const target = container.children[selectedIndex] as HTMLElement | undefined
    if (!target) return
    const top = target.offsetTop
    const bottom = top + target.offsetHeight
    const viewTop = container.scrollTop
    const viewBottom = viewTop + container.clientHeight
    if (top < viewTop || target.offsetHeight >= container.clientHeight) container.scrollTop = top
    else if (bottom > viewBottom) container.scrollTop = bottom - container.clientHeight
  }, [selectedIndex, visible, matches.length])

  return (
    <div ref={containerRef} class={`slash-autocomplete${visible ? ' visible' : ''}`} id="slash-autocomplete">
      {matches.map((cmd, i) => (
        <SlashItem
          key={`${cmd.name}${cmd.shadowed ? ':shadowed' : ''}`}
          name={cmd.name}
          description={cmd.description}
          shadowed={cmd.shadowed}
          isSelected={i === selectedIndex}
          onClick={() => onSelect(cmd.name === '/model' ? cmd.name + ' ' : cmd.name)}
          onMouseEnter={() => onHover(i)}
        />
      ))}
    </div>
  )
}
