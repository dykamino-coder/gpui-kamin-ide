# Test support

Shared by the tests of every Bridge package. It is not a package of its own:
import it by path.

**No test may touch the real home folder.** `setup.mjs` gives each test process an
empty home and removes the variables that could point a CLI at a real profile. It
fails the run when a test writes to the real home. On CI it also compares the real
home before and after the run. It deletes its folder on exit.

| File | Use |
|---|---|
| `setup.mjs` | Import it first in a Vitest configuration and list it in `setupFiles` |
| `run-node-tests.mjs` | Runs `node --test` under the same protection |
| `home-env.mjs` | `homeEnvironment(folder)`: the variables for a child process that gets its own environment |
| `hang-guards.mjs` | Time limits for a test that hangs |
| `wait-limit.mjs` | The same limit for `vi.waitFor`; list it in `setupFiles` |
| `tree-kill.ts` | Answers `taskkill` in the shell's tests, which must not wait for the WMI service of the host |
| `home-guard.mjs`, `home-write-guard.mjs`, `windows-home-metadata.ps1` | Parts of `setup.mjs` |

```sh
node ../test-support/run-node-tests.mjs --import tsx --test test/*.test.ts
```

The time limits only end a test that would wait forever. Do not use them to decide
what a passing test waits for: wait for the event.
