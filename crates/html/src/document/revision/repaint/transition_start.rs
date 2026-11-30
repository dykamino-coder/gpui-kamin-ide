//! The style change event of a restyle starts CSS transitions
//! (css-transitions-1 §3): a value `transition-property` lists changes
//! between the before-change and after-change style of an element, and
//! those listed values transition; every other one changes at once. The transition runs from the before-change value, or from
//! the value a running transition shows now (a reversed hover continues
//! from where it is, §3.1), to the after-change style; the element's boxes
//! are built again and play it on the document timeline
//! (`dom::walk::transition`). A transition is started by any restyle —
//! a state, a class or an attribute change alike.

use crate::document::Document;
use crate::document::revision::mutation::States;
use crate::style::animation::transition::Transition;
use crate::style::computed::Computed;
use markup5ever_rcdom::Handle;

impl Document {
    /// Start the transition of `target` restyled from `old` to `new` in the
    /// batch's `states` (it holds once the batch is written);
    /// `Some(why)` when one started, so its boxes must be built again.
    pub(super) fn start_transition(
        &self,
        states: &mut States,
        target: &Handle,
        old: &Computed,
        new: &Computed,
    ) -> Option<&'static str> {
        let timing = new.reset_context.transition?;
        // A combined duration of zero starts none (css-transitions-1 §3).
        if timing.seconds.max(0.0) + timing.delay <= 0.0 {
            return None;
        }
        // Only a change of a listed property starts one (css-transitions-1 §3).
        if !timing.properties.changed(old, new) {
            return None;
        }
        // A running CSS animation overrides the transitioned values (css-transitions-1 §3).
        if new.reset_context.animation.is_some() {
            return None;
        }
        let key = target.key().packed();
        let now = self.state.animation.now();
        let store = &self.state.values.element_states;
        let vcx = self.state.values();
        let from = match store.transition(key) {
            Some(running) if now < running.start + f64::from(running.seconds) => {
                let progress = (now - running.start) / f64::from(running.seconds).max(1e-6);
                let frames = [(0.0, running.eased(old)), (1.0, old.clone())];
                crate::style::animation::frame_at(&frames, progress.max(0.0) as f32, vcx)
            }
            _ => old.clone(),
        };
        let from = Box::new(from);
        states.start_transition(
            &self.state.values,
            key,
            Transition {
                from,
                start: now + f64::from(timing.delay),
                seconds: timing.seconds.max(0.0),
                easing: timing.easing,
                properties: timing.properties,
            },
        );
        Some("transition")
    }
}
