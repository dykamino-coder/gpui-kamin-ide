// Live F-A: after the model round trip a full transcript repaint
// overflows the viewport. The PTY splits the lower rule after 13 characters;
// finishing it scrolls the top rule and prompt printed in the preceding packet.
export function scrollingPromptChunks(footer = 'Gemini 4 Neon · low') {
  const rule = '─'.repeat(83)
  return [
    '\x1b[?2026h\x1b[H\x1b[2J' + 'previous answer\r\n'.repeat(25) + `${rule}\r\n>\r\n${rule.slice(0, 13)}`,
    `${rule.slice(13)}\r\n? for shortcuts${' '.repeat(49)}${footer}\r\x1b[2A\x1b[2C\x1b[?2026l`,
  ]
}

// Keep the fake's output byte-for-byte replayable: ConPTY may coalesce or
// normalize packets, so the detector test also consumes these exact chunks.
export function splitScrollingPrompt(stream, enabled) {
  const original = stream.write.bind(stream)
  stream.write = (data, ...args) => {
    if (enabled() && typeof data === 'string') {
      const start = data.indexOf('\x1b[?2026h\x1b[H\x1b[2J')
      const boundary = start < 0 ? -1 : data.indexOf('>\r\n' + '─'.repeat(13), start)
      if (boundary >= 0) {
        const at = boundary + 3 + 13
        original(data.slice(0, at))
        setTimeout(() => original(data.slice(at), ...args), 40)
        return true
      }
    }
    return original(data, ...args)
  }
}
