//! The style change event of a restyle starts, reverses and cancels CSS
//! transitions (css-transitions-1 §3, Overview.bs:780-999): a value
//! `transition-property` lists changes between the before-change and
//! after-change style of an element, and those listed values transition;
//! every other one changes at once. A running transition whose end value the
//! after-change style changes continues from its current value; one that
//! goes back to where it logically started is shortened by how far it got
//! (the reversing shortening factor); one whose properties the after-change
//! style no longer lists is cancelled. The element's boxes are built again
//! and play the transition on the document timeline (`dom::walk::transition`).
//! A transition is started by any restyle — a state, a class or an attribute
//! change alike.

use crate::document::Document;
use crate::document::revision::mutation::States;
use crate::style::animation::transition::Transition;
use crate::style::animation::transition_properties::TransitionProperties;
use crate::style::computed::{Computed, TransitionTiming};
use markup5ever_rcdom::Handle;

impl Document {
    /// The style change event of `target` restyled from `old` to `new` in
    /// the batch's `states` (it holds once the batch is written);
    /// `Some(why)` when a transition started, was cancelled or removed, so
    /// its boxes must be built again.
    pub(super) fn start_transition(
        &self,
        states: &mut States,
        target: &Handle,
        old: &Computed,
        new: &Computed,
    ) -> Option<&'static str> {
        // A running CSS animation overrides the transitioned values (css-transitions-1 §3).
        if new.reset_context.animation.is_some() {
            return None;
        }
        let key = target.key().packed();
        let now = self.state.animation.now();
        let values = &self.state.values;
        let timing = new.reset_context.transition;
        let listed = timing.map_or(TransitionProperties::NONE, |t| t.properties);
        let mut put = |t: Option<Transition>| {
            states.start_transition(values, key, t);
            Some("transition")
        };
        let Some(running) = values.element_states.transition(key) else {
            return started(timing?, old, old, 1.0, now, new).map(|t| put(Some(t)))?;
        };
        // No matching transition-property value: cancel the running one or
        // remove the completed one (Overview.bs:857-866).
        if !listed.intersects(running.properties) {
            return put(None);
        }
        let timing = timing?;
        if running.ended(now) {
            // A completed transition with another end value goes (:849-856).
            return match started(timing, old, old, 1.0, now, new) {
                Some(t) => put(Some(t)),
                None if running.properties.changed(&running.end, new) => put(None),
                None => None,
            };
        }
        if !running.properties.changed(&running.end, new) {
            return None;
        }
        let current = running.current(now, self.state.values());
        // The after-change value is where it is now, or no time to go: cancel (:874-892).
        if !running.properties.changed(&current, new) || combined(timing) <= 0.0 {
            return put(None);
        }
        // Back to its reversing-adjusted start value: shortened by the
        // portion of the way it went (:893-963).
        if !running.properties.changed(&running.reversing_start, new) {
            let s = running.shortening;
            let factor = (running.output(now) * s + 1.0 - s).abs().clamp(0.0, 1.0);
            return started(timing, &current, &running.end, factor, now, new)
                .map(|t| put(Some(t)))?;
        }
        started(timing, &current, &current, 1.0, now, new).map(|t| put(Some(t)))?
    }
}

/// The combined duration of `timing` (Overview.bs:760-762).
fn combined(timing: TransitionTiming) -> f32 {
    timing.seconds.max(0.0) + timing.delay
}

/// A transition of `timing`'s properties from `from` to `new` starting at
/// `now`, with reversing-adjusted start value `reversing` and shortening
/// `factor`; `None` when it would not start: no listed value changes, or
/// its combined duration is not positive (Overview.bs:795-846).
fn started(
    timing: TransitionTiming,
    from: &Computed,
    reversing: &Computed,
    factor: f32,
    now: f64,
    new: &Computed,
) -> Option<Transition> {
    if combined(timing) <= 0.0 || !timing.properties.changed(from, new) {
        return None;
    }
    // A negative delay of a shortened transition is shortened too (:936-945).
    let delay = if timing.delay < 0.0 {
        timing.delay * factor
    } else {
        timing.delay
    };
    Some(Transition {
        from: Box::new(from.clone()),
        end: Box::new(new.clone()),
        reversing_start: Box::new(reversing.clone()),
        shortening: factor,
        start: now + f64::from(delay),
        seconds: timing.seconds.max(0.0) * factor,
        easing: timing.easing,
        properties: timing.properties,
    })
}
