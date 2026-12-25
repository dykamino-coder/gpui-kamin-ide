import os from 'node:os'

// Git for Windows shares the first Bash process's /tmp mount across
// processes. Its TMP must survive disposal of this fixture. Node uses
// TEMP on Windows and TMPDIR on Unix, so its files remain inside the test.
export function fixtureTemp(tmp: string) {
  return { TEMP: tmp, TMPDIR: tmp, TMP: process.platform === 'win32' ? process.env.TMP || os.tmpdir() : tmp }
}
