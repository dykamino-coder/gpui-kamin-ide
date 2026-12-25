import fs from 'fs'
import path from 'path'

/** Publish only complete checkouts. On failure we own only the directory
 * returned by mkdtemp, never a pre-existing or concurrently created target. */
export async function publishCheckout(target: string, populate: (temporary: string) => Promise<void>): Promise<void> {
  const parent = path.dirname(target)
  await fs.promises.mkdir(parent, { recursive: true })
  if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Linked checkout directory')
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('Checkout directory already exists')
  const temporary = await fs.promises.mkdtemp(path.join(parent, '.bridge-clone-'))
  try {
    await populate(temporary)
    if (fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error('Checkout appeared during clone')
    await fs.promises.rename(temporary, target)
  } catch (error) {
    await fs.promises.rm(temporary, { recursive: true, force: true })
    throw error
  }
}
