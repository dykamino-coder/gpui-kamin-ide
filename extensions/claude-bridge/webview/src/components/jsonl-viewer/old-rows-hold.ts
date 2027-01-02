/** While the next chat is on its way, the header and the field are its own already and
 *  the rows are still those of the last one. They stay where they are on the screen,
 *  whichever of the two grew. Asked at every change of size, before the paint; true
 *  while the rows are the old ones. */
export function createOldRowsHold(): (host: HTMLElement, old: boolean) => boolean {
  let last: number | null = null
  return (host, old) => {
    const { top } = host.getBoundingClientRect()
    const down = top - (last ?? top)
    last = top
    if (old && down) host.scrollTop += down
    return old
  }
}
