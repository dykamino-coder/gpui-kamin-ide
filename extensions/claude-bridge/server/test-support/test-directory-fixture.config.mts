import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    include: [`test-support/test-directory-fixtures/${process.env.BRIDGE_DIRECTORY_FIXTURE ?? '*'}.mts`],
    maxWorkers: 1,
    globalSetup: ['./test-support/test-directory-fixture.global-setup.mts'],
    setupFiles: ['./test-support/test-directory.setup.mts'],
  },
})
