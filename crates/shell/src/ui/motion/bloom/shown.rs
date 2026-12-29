//! How a moment of the opening shows a part of the window.

use super::{Bloom, LARGEST, Part, SHRINK};
use gpui::{App, Bounds, LiveEffect, LiveSample, ScaledPixels, TransformationMatrix, point, px};

pub(super) struct Shown {
    pub(super) bloom: Bloom,
    pub(super) part: Part,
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
                Part::Content => (x * 3.0).min(1.0),
                Part::Shadow | Part::Veil => x,
            },
            transform: self.transform(),
            running: false,
        }
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let state = self.bloom.state.borrow();
        let large = state.placed(state.at, LARGEST);
        let large = large.union(&state.placed(state.at, 1.0 - SHRINK));
        Some(match self.part {
            Part::Content => large,
            Part::Veil => ink,
            // Its margins go with the window.
            Part::Shadow => {
                let at = state.at.scale(state.scale);
                let margin = |outer: ScaledPixels, inner: ScaledPixels| {
                    ScaledPixels((outer.0 - inner.0).max(0.0) * LARGEST)
                };
                Bounds::from_corners(
                    point(
                        large.left() - margin(at.left(), ink.left()),
                        large.top() - margin(at.top(), ink.top()),
                    ),
                    point(
                        large.right() + margin(ink.right(), at.right()),
                        large.bottom() + margin(ink.bottom(), at.bottom()),
                    ),
                )
            }
        })
    }

    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        if self.part != Part::Content {
            return None;
        }
        let state = self.bloom.state.borrow();
        let by = state.grown();
        let radius = px(self.bloom.radius * by).scale(state.scale);
        Some((state.placed(state.seen(), by), radius))
    }
}
