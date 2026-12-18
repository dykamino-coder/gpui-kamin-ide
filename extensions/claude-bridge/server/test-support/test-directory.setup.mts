import { afterAll, inject } from 'vitest'
import { installTestDirectories } from './test-directory.mts'

declare module 'vitest' {
  export interface ProvidedContext {
    testDirectoryRegistry: string
  }
}

afterAll(installTestDirectories(inject('testDirectoryRegistry')), 20_000)
