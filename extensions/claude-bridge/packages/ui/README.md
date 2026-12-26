# @kamin/bridge-ui

Browser behaviour that the chat page and the server's dashboard share. It needs
a DOM and no framework.

| Import | What it does |
|---|---|
| `escape-router` | One press of Escape closes one thing, the innermost |
| `terminal-console/index` | Mouse, wheel, copy and paste of an xterm.js console |
| `terminal-console/console.css` | The styles that go with it |
| `voice-recording` | Turns a recording into the WAV that the server accepts |
| `copy-text` | Copies a text, and rejects when the browser did not take it |
| `base64` | Fast base64 of large byte arrays |

## Escape

```ts
import { escapePriority, registerEscapeLayer } from '@kamin/bridge-ui/escape-router'

// While the menu is open:
const remove = registerEscapeLayer(escapePriority.menu, closeMenu, () => menuElement)
```

Register a layer when it opens and call the returned function when it closes. The
highest priority wins: panel, completion, menu, submenu, dialog. A layer opened
from inside another one wins over it, whatever the numbers. Pass the root element
for that. Holding the key down closes one layer only.

## Console

```ts
import { CONSOLE_OPTIONS, configureConsole } from '@kamin/bridge-ui/terminal-console/index'

const terminal = new Terminal({ ...CONSOLE_OPTIONS, theme })
terminal.open(container)
const dispose = configureConsole(terminal, container)
```

An ordinary drag selects text, and Alt with a drag goes to the program in the
terminal. The program may write to the clipboard (OSC 52, through
`createOsc52ClipboardProvider`) but never read it. The package does not import
xterm.js. It describes the few methods it needs in `types.ts`, so each page
brings its own copy.

## Recording

`encodeRecording(blob, signal)` returns base64 of a mono WAV at the rate of the
voice contract. It throws when the recording is empty or longer than the server
takes. Aborting the signal stops it.
