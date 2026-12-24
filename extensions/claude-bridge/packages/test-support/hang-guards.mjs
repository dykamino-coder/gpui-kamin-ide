// How long a test may take before it counts as hung. These bounds never decide
// what a passing test waits for: they only end one that would wait forever. The
// defaults (5 s a test, 1 s a poll) failed healthy tests that start processes
// on a machine that is also building.
export const POLL_LIMIT_MS = 15_000

export const hangGuards = {
  testTimeout: 30_000,
  hookTimeout: 60_000,
  expect: { poll: { timeout: POLL_LIMIT_MS } },
}
