//! A running CSS transition (css-transitions-1 §3): a style change event
//! changed a value of an element, and its after-change style transitions.
//! The document starts it (`values::element_states` keeps it by node key);
//! the walk plays it on the element's box as a one-shot animation from the
//! before-change value to the after-change style on the document timeline,
//! filling both ways, so a rebuild mid-flight continues where the timeline
//! is. The live animation path samples it every frame, layout values included.

use super::easing::Easing;
use super::transition_properties::TransitionProperties;
use crate::style::computed::{AnimSpec, Computed};

/// A transition of `properties` from their values in `from` (its start
/// value) to the after-change style, over `seconds` from `start` (its delay
/// passed) on the document's animation timeline, eased by `easing`. `end`
/// is the after-change style it started for (its end value),
/// `reversing_start` and `shortening` its reversing-adjusted start value
/// and reversing shortening factor (css-transitions-1 Overview.bs:557).
#[derive(Debug)]
pub struct Transition {
    pub from: Box<Computed>,
    pub end: Box<Computed>,
    pub reversing_start: Box<Computed>,
    pub shortening: f32,
    pub start: f64,
    pub seconds: f32,
    pub easing: Easing,
    pub properties: TransitionProperties,
}

impl Transition {
    /// The transition is past its end time at `now` (a completed one).
    pub fn ended(&self, now: f64) -> bool {
        now >= self.start + f64::from(self.seconds)
    }

    /// The output of its timing function at `now`.
    pub fn output(&self, now: f64) -> f32 {
        let progress = (now - self.start) / f64::from(self.seconds).max(1e-6);
        self.easing
            .sample(progress.clamp(0.0, 1.0) as f32, now < self.start)
    }

    /// Its current value at `now`: the end value with the listed values
    /// where the transition shows them.
    pub fn current(&self, now: f64, vcx: crate::values::ValueCx<'_>) -> Computed {
        let progress = (now - self.start) / f64::from(self.seconds).max(1e-6);
        let frames = [(0.0, self.eased(&self.end)), (1.0, (*self.end).clone())];
        crate::style::animation::frame_at(&frames, progress.clamp(0.0, 1.0) as f32, vcx)
    }

    /// The first frame towards `to`: `to` with the transitioned values
    /// of the before-change style; it carries the easing.
    pub fn eased(&self, to: &Computed) -> Computed {
        let mut from = self.properties.compose(&self.from, to);
        from.reset_context.animation_easing = Some(self.easing);
        from
    }

    /// Set `style` (the after-change style) to play the transition; its frames.
    pub fn play(&self, style: &mut Computed) -> Vec<(f32, Computed)> {
        let to = style.clone();
        style.reset_context.animation = Some(AnimSpec {
            name: String::new(),
            seconds: self.seconds,
            infinite: false,
            alternate: false,
            delay: self.start as f32,
            paused: false,
            names: Vec::new(),
            // Both: the before-change value holds through the delay, the
            // after-change style once the transition ends.
            fill: 3,
            iterations: 1.0,
            reverse: false,
            timeline: true,
        });
        vec![(0.0, self.eased(&to)), (1.0, to)]
    }
}
