# Smooth scrolling

`interactive::scroll_animation::Scroll` owns each scrollport trajectory. Line
wheel deltas, keys and scrollbar tracks set goals. Precise pixel deltas, dragging
and `Instant` cancel the trajectory and move the handle immediately. Absolute
clock samples on `on_next_frame` keep duration independent of display frequency.
Retargeting preserves the previous curve position and velocity.

CSSOM View leaves easing and duration to the user agent. The policy follows the
studied Blink model: ease-in-out, wheel 100–200 ms according to distance, keyboard
150 ms. Programmatic motion uses sqrt(distance)/60 seconds, bounded to 100–500 ms.
This is a chosen policy, not a measured claim of perceptual Chrome equivalence.
No upstream implementation was copied.

`Document::scroll_to/scroll_by` accept CSS pixels and `ScrollBehavior`. `Auto`
uses computed `scroll-behavior`, `Smooth` requests animation, and `Instant`
cancels it even when the target is unchanged. Future JS bindings use this same
contract; scrollIntoView computes geometry and submits goals to the relevant
scrollport controllers. The root value applies to the viewport; the body value
is not propagated. `App::reduce_motion` disables animation and finishes an active
trajectory when the preference changes.

Before a JS geometry query, `Document::synchronize_scrolling` synchronously
samples every live scrollport at one shared timestamp, without waiting for vsync
or rebuilding the document. `current_root_scroll_offset` includes this barrier;
`scroll_by` computes its relative goal from the current between-frame position.

A built frame of a document under its root scroller records a fixed 4000px past
each side of the scrollport, as Blink expands a scroller's cull rect by
`kPixelDistanceToExpand` whatever the gesture. Motion never waits for a frame:
it changes only `ScrollHandle`; paint snaps content to whole device pixels and
replays the record moved while the step stays in that interest. A step past it
builds the frame there (`frame_miss.scroll_interest`), as Blink paints again
once the cull rect changed enough (`CullRect::ChangedEnough`). That build skips
the settled blocks of the root flow that lie past the new interest
(`layout::reuse`), so it costs what the new interest shows, not the document.

The `--why` journal reports `scroll_animation.frames` and
`scroll_animation.builds`; text output includes animation frames / builds.
Counters record displayed motion frames and actual document builds on those
frames, including replay refusals. Deterministic viewport tests bound the motion
builds by the interest and compare replay paint against a fresh tree at the same
offset.
