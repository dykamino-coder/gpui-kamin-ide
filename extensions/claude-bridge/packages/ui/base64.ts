// Native encoding avoids building a second binary string in CEF. Older
// browsers encode multiples of three so only the final chunk has padding.
export function encodeBase64(bytes: Uint8Array): string {
  const view = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof view.toBase64 === 'function') return view.toBase64()
  const chunk = 3 * 2048
  let result = ''
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    result += btoa(String.fromCharCode(...bytes.subarray(offset, offset + chunk)))
  }
  return result
}
