// The protobuf wire format, as far as the steps of an agy conversation need it.

function varint(n: number): Buffer {
  const bytes: number[] = []
  do {
    const b = n % 128
    n = Math.floor(n / 128)
    bytes.push(b + (n ? 128 : 0))
  } while (n)
  return Buffer.from(bytes)
}
export const number = (field: number, n: number) => Buffer.concat([varint(field * 8), varint(n)])
export const bytes = (field: number, value: Buffer | string) => {
  const b = typeof value === 'string' ? Buffer.from(value) : value
  return Buffer.concat([varint(field * 8 + 2), varint(b.length), b])
}
export const message = (...fields: Buffer[]) => Buffer.concat(fields)

/** The fields of a message; `raw` keeps an unknown one byte for byte. */
export function protobufFields(input: Buffer): Array<{ field: number; wire: number; raw: Buffer; value: Buffer }> {
  let offset = 0
  const read = () => {
    let value = 0
    let scale = 1
    for (let count = 0; count < 10 && offset < input.length; count++) {
      const byte = input[offset++]!
      value += (byte & 127) * scale
      if (!(byte & 128)) return value
      scale *= 128
    }
    throw new Error('Invalid imported protobuf varint')
  }
  const fields = []
  while (offset < input.length) {
    const start = offset
    const tag = read()
    const wire = tag % 8
    let value: Buffer = Buffer.alloc(0)
    if (wire === 2) {
      const size = read()
      value = input.subarray(offset, offset + size)
      offset += size
    } else if (wire === 0) read()
    else if (wire === 1 || wire === 5) offset += wire === 1 ? 8 : 4
    else throw new Error('Invalid imported protobuf wire type')
    if (offset > input.length) throw new Error('Truncated imported protobuf field')
    fields.push({ field: Math.floor(tag / 8), wire, raw: input.subarray(start, offset), value })
  }
  return fields
}
