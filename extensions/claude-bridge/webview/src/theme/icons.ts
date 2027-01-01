// The icons of the pages, a small font of thin outlines, and the fonts of text and code.
import '@kamin/bridge-ui/icons/icons.css'
import '@kamin/bridge-ui/fonts/fonts.css'

// A font is read with its first text. The first buttons of the page would stand
// without their icons for a frame, so it is asked for as the page begins.
document.fonts.load("1em 'KBridge Icons'").catch(() => {})
