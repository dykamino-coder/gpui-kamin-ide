const vint = (value: number): Buffer => {
  const bytes: number[] = []
  do {
    const byte = value % 128
    value = Math.floor(value / 128)
    bytes.push(byte | (value ? 128 : 0))
  } while (value)
  return Buffer.from(bytes)
}
const scalar = (n: number, value: number) => Buffer.concat([vint(n * 8), vint(value)])
const block = (n: number, value: string | Buffer) => {
  const bytes = Buffer.from(value)
  return Buffer.concat([vint(n * 8 + 2), vint(bytes.length), bytes])
}
export function descriptor(fieldName = 'step', number = 1, type = 11, cardinality = 3): Buffer {
  const field = Buffer.concat([
    block(1, fieldName),
    scalar(3, number),
    scalar(4, cardinality),
    scalar(5, 11),
    block(6, '.fixture.Step'),
    block(10, fieldName),
    scalar(17, 1),
  ])
  const trajectory = Buffer.concat([
    block(1, 'Trajectory'),
    block(2, field),
    block(9, Buffer.concat([scalar(1, 20), scalar(2, 30)])),
  ])
  const step = Buffer.concat([
    block(1, 'Step'),
    block(
      2,
      Buffer.concat([block(1, 'type'), scalar(3, 1), scalar(4, 1), scalar(5, 14), block(6, '.fixture.CortexStepType')]),
    ),
    block(2, Buffer.concat([block(1, 'payload'), scalar(3, 2), scalar(4, 1), scalar(5, type === 11 ? 9 : type)])),
  ])
  const enumeration = Buffer.concat([
    block(1, 'CortexStepType'),
    block(2, Buffer.concat([block(1, 'CORTEX_STEP_TYPE_UNSPECIFIED'), scalar(2, 0)])),
  ])
  return Buffer.concat([
    block(1, 'fixture.proto'),
    block(2, 'fixture'),
    block(4, trajectory),
    block(4, step),
    block(5, enumeration),
    block(12, 'proto3'),
  ])
}
