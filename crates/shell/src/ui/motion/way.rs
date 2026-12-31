//! How something that changed comes to its place: a page of a sheet, the arrow of
//! a folder, an icon that took the place of another.

use gpui::{
    App, Bounds, LiveEffect, LiveSample, Pixels, Point, ScaledPixels, TransformationMatrix, point,
    px, radians, size,
};
use kamin_metrics::controls as motion;
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Way {
    /// A passive hint has already waited for the hover delay.
    Fade,
    /// From the side it lies on, inside a sheet with corners of this radius.
    Page { radius: f32 },
    /// A quarter of a circle.
    Fold,
    /// Grows and turns a little past its place.
    Swap,
}

/// From how far a page comes.
const FAR: f32 = 18.0;

/// Where it is now. All it needs of the element.
pub(super) struct Step {
    pub(super) way: Way,
    /// From 0 to 1; at 1 it stands.
    pub(super) done: f32,
    /// 1.0: what it shows comes after what it showed.
    pub(super) side: f32,
    pub(super) at: Bounds<Pixels>,
    pub(super) scale: f32,
}

impl Way {
    pub(super) fn seconds(self) -> f32 {
        match self {
            Self::Fade => motion::MOTION_FADE as f32 / 1000.0,
            Self::Page { .. } => motion::MOTION_PAGE as f32 / 1000.0,
            Self::Fold => motion::MOTION_FOLD as f32 / 1000.0,
            Self::Swap => motion::MOTION_SWAP as f32 / 1000.0,
        }
    }
}

/// `cubic-bezier` of CSS at the time `x`.
pub(super) fn bezier([x1, y1, x2, y2]: [f32; 4], x: f32) -> f32 {
    let at = |a: f32, b: f32, t: f32| {
        let back = 1.0 - t;
        3.0 * back * back * t * a + 3.0 * back * t * t * b + t * t * t
    };
    let (mut low, mut high) = (0.0, 1.0);
    for _ in 0..16 {
        let middle = (low + high) / 2.0;
        if at(x1, x2, middle) < x {
            low = middle;
        } else {
            high = middle;
        }
    }
    at(y1, y2, (low + high) / 2.0)
}

impl Step {
    fn sample(&self) -> LiveSample {
        let (opacity, transform) = match self.way {
            Way::Fade => (self.done, TransformationMatrix::unit()),
            Way::Page { .. } => {
                let left = (1.0 - self.done).powi(3);
                let mut transform = TransformationMatrix::unit();
                transform.translation = [FAR * self.side * left * self.scale, 0.0];
                (1.0 - left, transform)
            }
            Way::Fold => {
                let left = 1.0 - bezier(motion::EASE_ENTER, self.done);
                (1.0, self.around_middle(-90.0 * self.side * left, 1.0))
            }
            Way::Swap => {
                let come = bezier(motion::EASE_PRESS, self.done);
                let turned = self.around_middle(-70.0 * (1.0 - come), 0.5 + 0.5 * come);
                ((self.done * 3.0).min(1.0), turned)
            }
        };
        LiveSample {
            opacity,
            transform,
            running: false,
        }
    }

    fn around_middle(&self, degrees: f32, grown: f32) -> TransformationMatrix {
        let middle = self.at.center().scale(self.scale);
        TransformationMatrix::unit()
            .translate(middle)
            .rotate(radians(degrees.to_radians()))
            .scale(size(grown, grown))
            .translate(point(ScaledPixels(-middle.x.0), ScaledPixels(-middle.y.0)))
    }
}

pub(super) struct Moving(pub(super) Rc<RefCell<Step>>);

impl LiveEffect for Moving {
    fn sample(&self, _: &App) -> LiveSample {
        self.0.borrow().sample()
    }

    fn reach(&self, ink: Bounds<ScaledPixels>) -> Option<Bounds<ScaledPixels>> {
        let step = self.0.borrow();
        let out: Point<ScaledPixels> = match step.way {
            Way::Fade => return Some(ink),
            Way::Page { .. } => point(px(FAR), px(0.0)).scale(step.scale),
            // The corners of a square that turns and overshoots.
            Way::Fold | Way::Swap => point(ink.size.width * 0.3, ink.size.height * 0.3),
        };
        let grown = size(ink.size.width + out.x * 2.0, ink.size.height + out.y * 2.0);
        Some(Bounds::new(ink.origin - out, grown))
    }

    fn clip(&self) -> Option<(Bounds<ScaledPixels>, ScaledPixels)> {
        let step = self.0.borrow();
        let Way::Page { radius } = step.way else {
            return None;
        };
        Some((step.at.scale(step.scale), px(radius).scale(step.scale)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step(way: Way, done: f32) -> LiveSample {
        let at = Bounds::new(point(px(100.0), px(40.0)), size(px(14.0), px(14.0)));
        let (side, scale) = (1.0, 1.25);
        let step = Step {
            way,
            done,
            side,
            at,
            scale,
        };
        step.sample()
    }

    #[test]
    fn at_the_end_everything_stands_in_its_place() {
        for way in [Way::Page { radius: 16.0 }, Way::Fold, Way::Swap, Way::Fade] {
            let end = step(way, 1.0);
            assert!(end.opacity > 0.999);
            let [[a, b], [c, d]] = end.transform.rotation_scale;
            assert!((a - 1.0).abs() < 1e-3 && (d - 1.0).abs() < 1e-3);
            assert!(b.abs() < 1e-3 && c.abs() < 1e-3);
            let [x, y] = end.transform.translation;
            assert!(x.abs() < 0.1 && y.abs() < 0.1, "{x} {y}");
        }
    }

    #[test]
    fn a_passive_hint_fades_in_place_without_an_extra_hold() {
        let way = Way::Fade;
        assert_eq!(way.seconds(), motion::MOTION_FADE as f32 / 1000.0);
        for i in 0..=10 {
            let progress = i as f32 / 10.0;
            let sample = step(way, progress);
            assert_eq!(sample.opacity, progress);
            assert_eq!(sample.transform.translation, [0.0, 0.0]);
            assert_eq!(sample.transform.rotation_scale, [[1.0, 0.0], [0.0, 1.0]]);
        }
    }

    /// The arrow that points down starts as the one that points right.
    #[test]
    fn a_fold_starts_a_quarter_back_and_keeps_its_middle() {
        let start = step(Way::Fold, 0.0).transform;
        let [[a, b], [c, d]] = start.rotation_scale;
        assert!(a.abs() < 1e-3 && (b - 1.0).abs() < 1e-3);
        assert!((c + 1.0).abs() < 1e-3 && d.abs() < 1e-3);
        let (x, y) = (107.0 * 1.25, 47.0 * 1.25);
        let [left, top] = start.translation;
        assert!((a * x + b * y + left - x).abs() < 1e-2);
        assert!((c * x + d * y + top - y).abs() < 1e-2);
    }

    #[test]
    fn a_swap_goes_past_its_place_and_comes_back() {
        let most = (0..=100)
            .map(|i| bezier(motion::EASE_PRESS, i as f32 / 100.0))
            .fold(0.0, f32::max);
        assert!(most > 1.01 && most < 1.2, "{most}");
    }
}
