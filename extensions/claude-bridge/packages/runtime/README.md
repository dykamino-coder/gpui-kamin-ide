# @kamin/bridge-runtime

Timers that know their owner. The Bridge server takes its timers from here, so a
timer left behind by a closed chat shows up under a name, not as a number.

```ts
import { registeredTimers, registeredTimerCounts } from '@kamin/bridge-runtime/registered-timers'

const { setTimeout, clearTimeout } = registeredTimers('core.pty.prompt-wait')

registeredTimerCounts()
// { total: 1, byKind: { 'core.pty.prompt-wait': { deadlines: 1, intervals: 0 } } }
```

- Name the timers after the file that creates them. A raw `setTimeout` in the
  server's code fails `periodic-timers.test.ts`.
- The functions return Node's own handles: `ref`, `unref`, `refresh` and callback
  arguments work as usual. A timer costs one map entry, and a tick costs nothing.
- Clear a timer with the functions of the same call. The global `clearTimeout`
  stops it but leaves it in the counts.
- The server's diagnostics report the counts.
