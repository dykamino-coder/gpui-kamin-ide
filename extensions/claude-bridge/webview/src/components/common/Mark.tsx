import type { JSX } from 'preact'

const EDGE = 'M255 0 410 42Q475 62 475 130V328C475 420 360 478 255 510C150 478 37 420 37 328V130Q37 62 102 42Z'
const FACE = 'M255 28 404 68Q444 80 444 132V328C444 400 345 450 255 477C165 450 67 400 67 328V132Q67 80 107 68Z'
const LETTER = 'M142 108h27q12 0 12 12v87L322 46l59 16L227 237 381 421l-46 27L190 279l-9 10v82q0 12-12 12h-27q-12 0-12-12V120q0-12 12-12Z'

/** The shield of the program, `size` high: white on dark, blue on light. */
export function Mark({ size, id = 'mark' }: { size: number; id?: string }): JSX.Element {
  return (
    <svg height={size} width={size * 80 / 92} viewBox="30 -4 452 520" role="img" aria-label="KBridge">
      <defs>
        <clipPath id={`${id}-l`}><path d="M0-9h255v540H0z" /></clipPath>
        <clipPath id={`${id}-r`}><path d="M255-9h260v540H255z" /></clipPath>
      </defs>
      <path fill="var(--mark-edge-left)" clip-path={`url(#${id}-l)`} d={EDGE} />
      <path fill="var(--mark-edge-right)" clip-path={`url(#${id}-r)`} d={EDGE} />
      <path fill="var(--mark-left)" clip-path={`url(#${id}-l)`} d={FACE} />
      <path fill="var(--mark-right)" clip-path={`url(#${id}-r)`} d={FACE} />
      <path fill="var(--mark-letter)" d={LETTER} />
    </svg>
  )
}
