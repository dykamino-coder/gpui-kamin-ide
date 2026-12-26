import fs from 'fs'
import path from 'path'
import { moveFolder } from '../../move-folder'

/** Publish only complete checkouts. On failure we own only the directory
 * returned by mkdtemp, never a pre-existing or concurrently created target. */
export async function publishCheckout(target: string, populate: (temporary: string) => Promise<void>): Promise<void> {
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('Checkout directory already exists')
  await publishNamedCheckout(path.dirname(target), async temporary => {
    await populate(temporary)
    return path.basename(target)
  })
}

/** The same where only the files tell the name of the folder: `populate` answers with it. */
export async function publishNamedCheckout(parent: string, populate: (temporary: string) => Promise<string>): Promise<string> {
  await fs.promises.mkdir(parent, { recursive: true })
  if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Linked checkout directory')
  const temporary = await fs.promises.mkdtemp(path.join(parent, '.bridge-clone-'))
  try {
    const name = await populate(temporary)
    const target = path.join(parent, name)
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('Checkout appeared during clone')
    await moveFolder(temporary, target)
    return name
  } catch (error) {
    await fs.promises.rm(temporary, { recursive: true, force: true })
    throw error
  }
}
