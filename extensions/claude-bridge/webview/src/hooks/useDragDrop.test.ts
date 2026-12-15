import { describe, expect, it } from 'vitest'
import { splitDroppedFolders } from '../lib/transfer-files'

function item(name: string, isDirectory: boolean): DataTransferItem {
  const file = { name, type: '' } as File
  return {
    kind: 'file',
    type: '',
    getAsFile: () => file,
    webkitGetAsEntry: () => ({ name, isDirectory, isFile: !isDirectory }) as FileSystemEntry,
    getAsString: () => undefined,
  } as unknown as DataTransferItem
}

function transfer(items: DataTransferItem[]): DataTransfer {
  return { items, files: items.map(i => i.getAsFile()) } as unknown as DataTransfer
}

describe('splitDroppedFolders', () => {
  it('keeps every dropped file and captures directory handles during the drop', () => {
    const dirs: FileSystemDirectoryEntry[] = []
    const { files, folders } = splitDroppedFolders(transfer([
      item('a.txt', false), item('photos', true), item('b.png', false),
    ]), folder => dirs.push(folder))
    expect(dirs.map(d => d.name)).toEqual(['photos'])
    expect(files.map(f => f.name)).toEqual(['a.txt', 'b.png'])
    expect(folders).toEqual(['photos'])
  })

  it('falls back to the file list when the drop carries no items', () => {
    const file = { name: 'c.md', type: '' } as File
    const { files, folders } = splitDroppedFolders({ items: [], files: [file] } as unknown as DataTransfer)
    expect(files).toEqual([file])
    expect(folders).toEqual([])
  })

  it('recovers native files when item access fails without duplicating files or attaching folders', () => {
    const a = { name: 'first.txt' } as File
    const b = { name: 'second.txt' } as File
    const missing = { kind: 'file', getAsFile: () => null, webkitGetAsEntry: () => { throw new Error('unavailable') } }
    const dt = { items: [missing, item('photos', true), item(b.name, false)],
      files: [a, { name: 'photos' }, b] } as unknown as DataTransfer
    expect(splitDroppedFolders(dt)).toEqual({ files: [a, b], folders: ['photos'] })
  })

  it('recovers files in a partial native list with a folder and an unreadable item', () => {
    const first = { name: 'one' }
    const second = { name: 'two' }
    const folder = { name: 'photos' }
    const items = [item('photos', true), { kind: 'file', getAsFile: () => null }]
    const dt = { items, files: [folder, first, second] } as unknown as DataTransfer
    expect(splitDroppedFolders(dt)).toEqual({ files: [first, second], folders: ['photos'] })
  })

  it('keeps an item missing from FileList alongside files missing from the items', () => {
    const files = [{ name: 'a.txt' }, { name: 'b.txt' }]
    const dt = { items: [item('c.txt', false)], files } as unknown as DataTransfer
    expect(splitDroppedFolders(dt).files.map(f => f.name)).toEqual(['a.txt', 'b.txt', 'c.txt'])
  })

  it('preserves repeated names and reconciles equally long but different lists', () => {
    const files = [{ name: 'same' }, { name: 'other' }]
    const items = [item('same', false), item('same', false)]
    const dt = { items, files } as unknown as DataTransfer
    expect(splitDroppedFolders(dt).files.map(f => f.name)).toEqual(['same', 'other', 'same'])
  })

  it('keeps both partial native views when the entry API is absent and their lengths agree', () => {
    const listed = { name: 'listed.txt' }
    const direct = { name: 'direct.txt' }
    const items = [{ kind: 'file', getAsFile: () => direct }]
    const dt = { items, files: [listed] } as unknown as DataTransfer
    expect(splitDroppedFolders(dt).files).toEqual([listed, direct])
  })

  it('does not discard real bytes named like a folder in a partial FileList', () => {
    const file = { name: 'photos', size: 20 }
    const dt = { items: [item('photos', true)], files: [{ name: 'photos', size: 0 }, file] } as unknown as DataTransfer
    expect(splitDroppedFolders(dt)).toEqual({ files: [file], folders: ['photos'] })
  })

  it.each([0, 4096])('distinguishes a folder and a namesake of size %i by identity', size => {
    const directory = { name: 'photos', size }
    const file = { name: 'photos', size }
    const folder = { ...item('photos', true), getAsFile: () => directory }
    for (const files of [[directory], [directory, file]]) {
      const dt = { items: [folder], files } as unknown as DataTransfer
      expect(splitDroppedFolders(dt)).toEqual({ files: files.slice(1), folders: ['photos'] })
    }
  })

  it('keeps a nonempty namesake if the list omits the directory placeholder', () => {
    const file = { name: 'photos', size: 20 }
    const dt = { items: [item('photos', true)], files: [file] } as unknown as DataTransfer
    expect(splitDroppedFolders(dt)).toEqual({ files: [file], folders: ['photos'] })
  })

  it('does not silently lose trailing files from a partial item list', () => {
    const files = [{ name: 'one' }, { name: 'two' }]
    const dt = { items: [item('one', false)], files } as unknown as DataTransfer
    expect(splitDroppedFolders(dt)).toEqual({ files, folders: [] })
  })
})
