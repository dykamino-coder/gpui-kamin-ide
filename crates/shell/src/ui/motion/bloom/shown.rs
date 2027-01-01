//! How a moment of the opening shows a part of the window.

use super::{Bloom, Opening, Part};
use gpui::{App, Bounds, LiveEffect, LiveSample, ScaledPixels, TransformationMatrix, px};
use std::cell::RefCell;
use std::rc::Rc;

/// How far a window has opened when its shadow comes. Under a smaller part it is
/// hardly seen and costs as much as the window itself.
const SHADE_FROM: f32 = 0.45;

/// The share of the shadow at `x` of the opening.
fn shade(x: f32) -> f32 {
    ((x - SHADE_FROM) / (1.0 - SHADE_FROM)).clamp(0.0, 1.0)
}

pub(super) struct Shown {
    pub(super) bloom: Bloom,
    pub(super) part: Part,
    pub(super) footprint: super::super::footprint::Footprint,
}

impl Shown {
    /// Where this moment puts the part.
    pub(super) fn transform(&self) -> TransformationMatrix {
        let state = self.bloom.state.borrow();
        let mut transform = TransformationMatrix::unit();
        match self.part {
            Part::Content => {
                let by = state.grown();
                let centre = state.centre().scale(state.scale);
                transform.rotation_scale = [[by, 0.0], [0.0, by]];
                transform.translation = [centre.x.0 * (1.0 - by), centre.y.0 * (1.0 - by)];
            }
            // It lies around what is seen, not around the whole window.
            Part::Shadow => {
                let whole = state.at.scale(state.scale);
                let seen = state.placed(state.seen(), state.grown());
                let across = seen.size.width.0 / whole.size.width.0.max(1.0);
                let down = seen.size.height.0 / whole.size.height.0.max(1.0);
                transform.rotation_scale = [[across, 0.0], [0.0, down]];
                transform.translation = [
                    seen.origin.x.0 - whole.origin.x.0 * across,
                    seen.origin.y.0 - whole.origin.y.0 * down,
                ];
            }
            Part::Veil => {}
        }
        transform
    }
}

impl LiveEffect for Shown {
    fn sample(&self, _: &App) -> LiveSample {
        let x = self.bloom.state.borrow().x.at.clamp(0.0, 1.0);
        LiveSample {
            opacity: match self.part {
                // Once the content is opaque the backdrop can be reused.
                // Growing the shadow must not invalidate the entire screen.
                Part::Content | Part::Veil => (x * 3.0).min(1.0),
                Part::Shadow => shade(x),
            },
            transform: self.transform(),
            running: false,
        }
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let state = self.bloom.state.borrow();
        // Both the revealed region and its scaled shadow stay inside
        // their final bounds. The centre of growth is clamped to the window.
        match self.part {
            Part::Content => Some(state.at.scale(state.scale)),
            Part::Shadow => {
                self.footprint.record(ink);
                Some(ink)
            }
            Part::Veil => Some(ink),
        }
    }

    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        if self.part == Part::Shadow {
            let state = self.bloom.state.borrow();
            if shade(state.x.at) == 0.0 {
                // Nothing of the window is painted again for it.
                let nowhere = Bounds::new(state.centre().scale(state.scale), Default::default());
                return Some((nowhere, ScaledPixels(0.0)));
            }
            return self.footprint.clip(self.transform());
        }
        if self.part != Part::Content {
            return None;
        }
        let state = self.bloom.state.borrow();
        let by = state.grown();
        let radius = px(self.bloom.radius * by).scale(state.scale);
        Some((state.placed(state.seen(), by), radius))
    }
}

/// A read-only view of a live opening. Never keep its motor alive.
pub(crate) struct Observation(std::rc::Weak<RefCell<Opening>>);

impl Observation {
    pub(crate) fn position(&self) -> Option<f32> {
        let state = self.0.upgrade()?;
        let opening = state.try_borrow().ok()?;
        Some(if opening.open {
            1.0
        } else {
            opening.x.at.clamp(0., 1.)
        })
    }
}

impl Bloom {
    pub(crate) fn observation(&self) -> Observation {
        Observation(Rc::downgrade(&self.state))
    }
}
