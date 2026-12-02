# Recording identity and incomplete frame timing

Recording handlers capture `Window::input_dispatch_start()` while their input
is active. The value is the same monotonic `Instant` written by `end_input`,
including nested handlers. Consumers join by this identity, never by a rounded
timestamp or containment of the handler's wall time in a dispatch interval.
The accessor does not create journal entries or invalidate the window.

An input still active when recording stops has no completed journal entry.
Consumers must preserve that action independently and avoid inventing a join.

`ForegroundEvent::Present` without `Presented` means no valid draw timing is
available. It does not prove that the previous scene was repeated: visibility,
power interruptions or invalidated frame samples can discard the draw timing.
Consumers must report such submissions separately from measured frames and
must not claim a new draw, repeated scene, renderer success or confirmed scanout.
