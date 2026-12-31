import { Button } from '../ui/Button'
import type { JSX } from 'preact'

// Codicon `debug-disconnect` (U+EAD0) outline extracted from crates/shell/assets/fonts/codicon.ttf
// (Y-flipped to SVG space, 300×300 UPM) so the header matches KaminIDE tabs and session rows
// without shipping the codicon font in the webview.
const DEBUG_DISCONNECT_PATH =
  'M288 12Q285 9 281 9Q277 9 275 12L236 51Q216 37 191.5 39Q167 41 149 59L146 61Q140 68 140 78Q140 88 146 95L206 154Q213 161 222.5 161Q232 161 239 154L243 150Q263 130 263 103Q262 81 249 64L288 25Q291 23 291 19Q291 15 288 12Z' +
  'M230 137 226 141Q225 142 223 142Q221 142 219 141L160 81Q158 80 158 78Q158 76 160 75L162 72Q177 57 198 57Q216 57 229.5 70Q243 83 243.5 103Q244 123 230 137Z' +
  'M153 171 136 188 112 164 128 147Q131 145 131 141Q131 137 128.5 134Q126 131 122 131Q118 131 115 134L99 150L94 146Q87 139 77.5 139Q68 139 61 146L57 150Q37 170 38 197Q38 219 51 236L12 275Q9 277 9 281Q9 285 12 288Q15 291 19 291Q23 291 25 288L64 249Q81 261 102 261Q116 261 128.5 256Q141 251 151 241L154 239Q161 232 161 222Q161 212 154 205L150 201L166 185Q169 182 169 178Q169 174 166 171.5Q163 169 159.5 169Q156 169 153 171Z' +
  'M140 225 138 228Q124 242 104.5 242.5Q85 243 71 230Q57 217 56.5 197Q56 177 70 163L74 159Q75 158 77 158Q79 158 81 159L140 219Q142 220 142 222Q142 224 140 225Z'

interface DisconnectButtonProps {
  onClick: () => void
  disabled?: boolean
}

export function DisconnectButton({ onClick, disabled }: DisconnectButtonProps): JSX.Element {
  return (
    <Button
      size="bare"
      disabled={disabled}
      onClick={onClick}
    >
      <svg
        viewBox="0 0 300 300"
        width="1em"
        height="1em"
        fill="currentColor"
        fill-rule="evenodd"
        clip-rule="evenodd"
        aria-hidden="true"
        data-icon="debug-disconnect"
        style="flex:none;font-size:16px;color:var(--text-muted)"
      >
        <path d={DEBUG_DISCONNECT_PATH} />
      </svg>
      Disconnect
    </Button>
  )
}
