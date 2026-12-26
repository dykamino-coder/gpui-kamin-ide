import { beforeEach, expect, it, vi } from 'vitest'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('../signals/toasts', () => ({ showToast }))
import { openOutside } from './open-outside'

beforeEach(() => showToast.mockClear())

it('says why a folder did not open and stays quiet when it did', async () => {
  await openOutside(Promise.resolve(), 'Folder was not opened')
  expect(showToast).not.toHaveBeenCalled()
  await openOutside(Promise.reject(new Error('There is no such file or folder: C:\\gone')), 'Folder was not opened')
  expect(showToast).toHaveBeenCalledWith({
    type: 'error', title: 'Folder was not opened', message: 'There is no such file or folder: C:\\gone',
  })
})