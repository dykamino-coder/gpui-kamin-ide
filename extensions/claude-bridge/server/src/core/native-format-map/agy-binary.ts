// Extracts non-protobuf native journal schemas from the compiled Antigravity
// CLI (`agy`) ELF64 Go binary:
//  1. `transcript_full.jsonl` / `transcript.jsonl` JSON line structs
//     (`chatconverters.stepSummary`, `toolCallSummary`, `mediaSummary`) directly
//     from Go runtime reflection metadata (`.rela.dyn` + `.data.rel.ro`).
//  2. Conversation SQLite tables and columns (`conversations/<id>.db`) from
//     embedded `CREATE TABLE IF NOT EXISTS` DDL and `dbtrajectory` GORM tags.
import { canonical, hash, type Definition, type Field, type Source } from './model.js'

const GO_KINDS = [
  'Invalid',
  'Bool',
  'Int',
  'Int8',
  'Int16',
  'Int32',
  'Int64',
  'Uint',
  'Uint8',
  'Uint16',
  'Uint32',
  'Uint64',
  'Uintptr',
  'Float32',
  'Float64',
  'Complex64',
  'Complex128',
  'Array',
  'Chan',
  'Func',
  'Interface',
  'Map',
  'Pointer',
  'Slice',
  'String',
  'Struct',
  'UnsafePointer',
] as const

interface ElfSection {
  name: string
  addr: bigint
  offset: number
  size: number
}
interface ElfContext {
  buf: Buffer
  reloc: Map<bigint, bigint>
  offToVaddr(off: number): bigint
  vaddrToOff(vaddr: bigint): number
  readPtr(vaddr: bigint): bigint
}

function openElf64(buf: Buffer): ElfContext | null {
  if (buf.length < 64 || buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46 || buf[4] !== 2)
    return null
  const shoff = Number(buf.readBigUInt64LE(40))
  const shentsize = buf.readUInt16LE(58)
  const shnum = buf.readUInt16LE(60)
  const shstrndx = buf.readUInt16LE(62)
  if (!shoff || !shnum || shstrndx >= shnum) return null
  const shstrOff = Number(buf.readBigUInt64LE(shoff + shstrndx * shentsize + 24))
  const sections: ElfSection[] = []
  for (let i = 0; i < shnum; i++) {
    const base = shoff + i * shentsize
    const nameOff = shstrOff + buf.readUInt32LE(base)
    sections.push({
      name: buf.toString('utf8', nameOff, buf.indexOf(0, nameOff)),
      addr: buf.readBigUInt64LE(base + 16),
      offset: Number(buf.readBigUInt64LE(base + 24)),
      size: Number(buf.readBigUInt64LE(base + 32)),
    })
  }
  const reloc = new Map<bigint, bigint>()
  const rela = sections.find((s) => s.name === '.rela.dyn')
  if (rela) {
    for (let i = 0; i < rela.size; i += 24) {
      if ((buf.readBigUInt64LE(rela.offset + i + 8) & 0xffffffffn) === 8n) {
        reloc.set(buf.readBigUInt64LE(rela.offset + i), buf.readBigUInt64LE(rela.offset + i + 16))
      }
    }
  }
  const offToVaddr = (off: number): bigint => {
    for (const s of sections)
      if (s.addr > 0n && off >= s.offset && off < s.offset + s.size) return s.addr + BigInt(off - s.offset)
    return 0n
  }
  const vaddrToOff = (vaddr: bigint): number => {
    for (const s of sections)
      if (s.addr > 0n && vaddr >= s.addr && vaddr < s.addr + BigInt(s.size)) return s.offset + Number(vaddr - s.addr)
    return -1
  }
  return { buf, reloc, offToVaddr, vaddrToOff, readPtr: (v) => reloc.get(v) ?? buf.readBigUInt64LE(vaddrToOff(v)) }
}

function readVarint(buf: Buffer, off: number): [number, number] {
  let value = 0
  for (let shift = 0; off < buf.length && shift < 35; shift += 7) {
    const b = buf[off++]!
    value |= (b & 0x7f) << shift
    if ((b & 0x80) === 0) return [value, off]
  }
  return [0, off]
}

function readGoName(buf: Buffer, off: number): { name: string; tag: string } {
  if (off < 0 || off + 3 >= buf.length) return { name: '', tag: '' }
  const flags = buf[off++]!
  const [nlen, p1] = readVarint(buf, off)
  if (nlen <= 0 || nlen > 500 || p1 + nlen > buf.length) return { name: '', tag: '' }
  const name = buf.toString('utf8', p1, p1 + nlen)
  let tag = ''
  if (flags & 2) {
    const [tlen, p3] = readVarint(buf, p1 + nlen)
    if (tlen > 0 && tlen < 500 && p3 + tlen <= buf.length) tag = buf.toString('utf8', p3, p3 + tlen)
  }
  return { name, tag }
}

function findFieldSliceStart(elf: ElfContext, fieldName: string, tagNeedle: string): bigint {
  const anchorText = Buffer.from(fieldName)
  let anchorVaddr = 0n
  for (let search = 0; (search = elf.buf.indexOf(anchorText, search)) >= 0; search++) {
    if (search < 2) continue
    const gn = readGoName(elf.buf, search - 2)
    if (gn.name === fieldName && gn.tag.includes(tagNeedle)) {
      anchorVaddr = elf.offToVaddr(search - 2)
      break
    }
  }
  if (!anchorVaddr) return 0n
  let hit = 0n
  for (const [k, v] of elf.reloc.entries()) {
    if (v === anchorVaddr) {
      hit = k
      break
    }
  }
  if (!hit) return 0n
  const tagKey = tagNeedle.split(':')[0]! + ':'
  while (hit >= 24n) {
    const gn = readGoName(elf.buf, elf.vaddrToOff(elf.readPtr(hit - 24n)))
    if (!gn.name || !/^[A-Za-z_]\w*$/.test(gn.name) || !gn.tag.includes(tagKey)) break
    hit -= 24n
  }
  return hit
}

function extractTranscriptStructs(elf: ElfContext): Record<string, Definition> {
  const startV = findFieldSliceStart(elf, 'TruncatedFields', 'json:"truncated_fields')
  if (!startV) return {}
  let rootStructVaddr = 0n
  for (const [k, v] of elf.reloc.entries()) {
    if (v !== startV) continue
    const cand = k - 56n
    const candOff = elf.vaddrToOff(cand)
    if (candOff >= 0 && (elf.buf[candOff + 23]! & 0x1f) === 25) {
      rootStructVaddr = cand
      break
    }
  }
  if (!rootStructVaddr) return {}

  const rootStrRel = elf.buf.readInt32LE(elf.vaddrToOff(rootStructVaddr) + 40)
  const stepNameHit = elf.buf.indexOf(Buffer.from('*chatconverters.stepSummary'))
  const typesBaseOff = stepNameHit >= 2 ? stepNameHit - 2 - rootStrRel : -1
  const goTypeName = (tVaddr: bigint, fallback: string): string => {
    const off = typesBaseOff >= 0 ? elf.vaddrToOff(tVaddr) : -1
    if (off < 0) return fallback
    const raw = readGoName(elf.buf, typesBaseOff + elf.buf.readInt32LE(off + 40)).name
    return raw ? raw.replace(/^\*/, '') : fallback
  }

  const definitions: Record<string, Definition> = {}
  const describeType = (tVaddr: bigint, fallback: string): { typeDesc: string; refs: string[] } => {
    const off = elf.vaddrToOff(tVaddr)
    if (off < 0) return { typeDesc: 'unknown', refs: [] }
    const kind = GO_KINDS[elf.buf[off + 23]! & 0x1f] ?? 'unknown'
    if (kind === 'Pointer' || kind === 'Slice') {
      const inner = describeType(elf.readPtr(tVaddr + 48n), fallback)
      return { typeDesc: `${kind === 'Pointer' ? '*' : '[]'}${inner.typeDesc}`, refs: inner.refs }
    }
    if (kind === 'Map') {
      const k = describeType(elf.readPtr(tVaddr + 48n), 'key')
      const v = describeType(elf.readPtr(tVaddr + 56n), 'val')
      return { typeDesc: `map[${k.typeDesc}]${v.typeDesc}`, refs: [...new Set([...k.refs, ...v.refs])].sort() }
    }
    if (kind !== 'Struct') return { typeDesc: kind.toLowerCase(), refs: [] }

    const structName = goTypeName(tVaddr, fallback)
    const defId = `transcript::${structName}`
    if (!definitions[defId]) {
      const fPtr = elf.readPtr(tVaddr + 56n)
      const fLen = Number(elf.buf.readBigUInt64LE(off + 64))
      const fields: Record<string, Field> = {}
      for (let i = 0; i < fLen; i++) {
        const fv = fPtr + BigInt(i * 24)
        const gn = readGoName(elf.buf, elf.vaddrToOff(elf.readPtr(fv)))
        const tagMatch = /json:"([^"]+)"/.exec(gn.tag)
        if (!tagMatch) continue
        const parts = tagMatch[1]!.split(',')
        const jsonName = parts[0]!
        if (!jsonName || jsonName === '-') continue
        const ft = describeType(elf.readPtr(fv + 8n), `${structName}.${gn.name}`)
        fields[jsonName] = {
          signature: canonical({
            goField: gn.name,
            goType: ft.typeDesc,
            omitempty: parts.includes('omitempty'),
            tag: gn.tag,
          }),
          refs: ft.refs,
          evidence: 'code',
        }
      }
      const sortedFields = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)))
      definitions[defId] = {
        id: defId,
        kind: 'transcript-struct',
        fields: sortedFields,
        signature: canonical({ goStruct: structName, fields: sortedFields }),
        source: 'agy-binary::chatconverters',
        evidence: 'code',
      }
    }
    return { typeDesc: structName, refs: [defId] }
  }

  describeType(rootStructVaddr, 'chatconverters.stepSummary')
  return definitions
}

function extractSqliteSchema(elf: ElfContext): Record<string, string[]> {
  const text = elf.buf.toString('latin1')
  const tables: Record<string, string[]> = {}
  const ddlRe = /CREATE TABLE IF NOT EXISTS ([a-z_][a-z0-9_]*)\s*\(([^)]{5,600})\)/g
  let m: RegExpExecArray | null
  while ((m = ddlRe.exec(text)) !== null) {
    const [, tbl, body] = m
    if (!/\b(?:idx|trajectory_id)\b|DEFAULT\s+'main'/.test(body!)) continue
    const cols = body!
      .split(',')
      .map((part) => part.trim().split(/\s+/)[0] ?? '')
      .filter((col) => /^[a-z_][a-z0-9_]*$/.test(col))
    if (cols.length) tables[tbl!] = [...new Set(cols)].sort()
  }
  // `steps` table is migrated by GORM in `dbtrajectory`: read columns from Go struct reflection.
  const stepStart = findFieldSliceStart(elf, 'StepPayload', 'gorm:"column:step_payload')
  if (stepStart) {
    const cols: string[] = []
    for (let cur = stepStart; ; cur += 24n) {
      const gn = readGoName(elf.buf, elf.vaddrToOff(elf.readPtr(cur)))
      if (!gn.name || !gn.tag.includes('gorm:')) break
      const col = /column:([a-z_][a-z0-9_]*)/.exec(gn.tag)?.[1]
      if (col) cols.push(col)
    }
    if (cols.length) tables['steps'] = [...new Set(cols)].sort()
  }
  return Object.fromEntries(Object.entries(tables).sort(([a], [b]) => a.localeCompare(b)))
}

export interface AgyBinaryExtras {
  definitions: Record<string, Definition>
  sources: Source[]
  sqliteSchema: Record<string, string[]>
}

/** Extracts `transcript_full.jsonl` Go structs and conversation SQLite schema from `agy`. */
export function extractAgyBinaryExtras(data: Buffer): AgyBinaryExtras {
  const elf = openElf64(data)
  if (!elf) return { definitions: {}, sources: [], sqliteSchema: {} }
  const definitions = extractTranscriptStructs(elf)
  const sqliteSchema = extractSqliteSchema(elf)
  const sources: Source[] = []
  if (Object.keys(definitions).length > 0)
    sources.push({ id: 'agy-binary::chatconverters', sha256: hash(canonical(definitions)), role: 'writer' })
  if (Object.keys(sqliteSchema).length > 0)
    sources.push({ id: 'agy-binary::dbtrajectory-sqlite', sha256: hash(canonical(sqliteSchema)), role: 'writer' })
  return { definitions, sources, sqliteSchema }
}
