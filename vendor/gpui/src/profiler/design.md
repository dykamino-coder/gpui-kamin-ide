# Recording identity and incomplete frame timing

Recording handlers capture `Window::input_dispatch_start()` while their input
is active. The value is the same monotonic `Instant` written by `end_input`,
including nested handlers. Consumers join by this identity, never by a rounded
timestamp or containment of the handler's wall time in a dispatch interval.
The accessor does not create journal entries or invalidate the window.

An input still active when recording stops has no completed journal entry.
Consumers must preserve that action independently and avoid inventing a join.
Its captured dispatch identity remains valid even without the completed entry.

Invalidating inputs outside a draw are retained by their WindowProfiler until
the next draw consumes them. InputFrame records that exact input-to-draw edge,
including changes to toolkit UI that perform no document draw. Power/visibility
invalidated inputs are excluded by the same validity check as frame samples.
Mid-draw inputs are excluded rather than attributed to an already running draw.
The event has zero work duration; it carries causality, not extra CPU work.
Consumers match the draw identity to a measured frame, without temporal inference.

`ForegroundEvent::Present` without `Presented` means no valid draw timing is
available. It does not prove that the previous scene was repeated: visibility,
power interruptions or invalidated frame samples can discard the draw timing.
Consumers must report such submissions separately from measured frames and
must not claim a new draw, repeated scene, renderer success or confirmed scanout.

TestAppContext::simulate_window_frame_request drives the platform frame callback
to exercise both draw and render-return in window-only causality tests.
