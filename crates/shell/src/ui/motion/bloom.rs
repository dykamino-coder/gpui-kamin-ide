//! A window of the program comes out of the thing that opened it: first along
//! one side, then along the other. While it opens, its content is one kept group
//! of which every frame shows a larger part (`Window::paint_live_group`), so a
//! frame of the opening draws nothing of it anew. When it is open the group is
//! dissolved: at rest it costs no more than any other element.

use super::spring::{Spring, steps};
use super::{Clock, next_frame};
use gpui::prelude::*;
use gpui::{
    AnyElement, App, Bounds, Context, LiveEffect, LiveSample, Pixels, Point, ScaledPixels,
    TransformationMatrix, Window, div, point, px, size,
};
use std::cell::{Cell, RefCell};
use std::rc::Rc;

const FORCE: (f32, f32) = (420.0, 27.0);
/// The size of what is seen first.
const SEED: f32 = 24.0;
/// How much smaller the content is at the start.
const SHRINK: f32 = 0.16;
/// The spring goes a little past its end.
const LARGEST: f32 = 1.02;

thread_local! {
    static INSIDE: Cell<bool> = const { Cell::new(false) };
}

/// What is being built is shown as a part of an opening window: it must be drawn
/// with it, not as a view of its own above it.
pub(crate) fn is_inside() -> bool {
    INSIDE.get()
}

/// Build with `f` what is drawn as one picture now, if `one` is set.
pub(super) fn together<R>(one: bool, f: impl FnOnce() -> R) -> R {
    let before = INSIDE.replace(one || INSIDE.get());
    let result = f();
    INSIDE.set(before);
    result
}

struct Opening {
    x: Spring,
    clock: Clock,
    open: bool,
    /// Where the window will stand, and what it comes out of.
    at: Bounds<Pixels>,
    from: Bounds<Pixels>,
    scale: f32,
}

/// The opening of one window. It lives as long as the window is shown.
#[derive(Clone)]
pub(crate) struct Bloom {
    state: Rc<RefCell<Opening>>,
    radius: f32,
}

impl Bloom {
    pub(crate) fn new(radius: f32) -> Self {
        let state = Opening {
            x: Spring {
                at: 0.0,
                speed: 0.0,
                to: 1.0,
            },
            clock: Clock::default(),
            open: super::at_once(),
            at: Bounds::default(),
            from: Bounds::default(),
            scale: 1.0,
        };
        Self {
            state: Rc::new(RefCell::new(state)),
            radius,
        }
    }

    pub(crate) fn is_opening(&self) -> bool {
        !self.state.borrow().open
    }

    /// The window stands at `at` and comes out of `from`.
    pub(crate) fn stand(&self, at: Bounds<Pixels>, from: Bounds<Pixels>, window: &Window) {
        let mut state = self.state.borrow_mut();
        (state.at, state.from, state.scale) = (at, from, window.scale_factor());
    }

    /// Build a part of the window with `f`.
    pub(crate) fn inside<R>(&self, f: impl FnOnce() -> R) -> R {
        together(self.is_opening(), f)
    }

    /// What counts the spring: a child of the window while it opens.
    pub(crate) fn motor(&self) -> AnyElement {
        let bloom = self.clone();
        crate::ui::ticking::alone("bloom", move || Motor { bloom }, |_| {})
            .absolute()
            .size(px(1.0))
            .into_any_element()
    }

    /// Paint a part of the window the way this moment shows it.
    pub(crate) fn paint(&self, part: Part, window: &mut Window, f: impl FnOnce(&mut Window)) {
        if !self.is_opening() {
            return f(window);
        }
        let effect = Shown {
            bloom: self.clone(),
            part,
        };
        window.paint_live_group(Rc::new(effect), f);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Part {
    Content,
    Shadow,
    /// What darkens the program behind the window.
    Veil,
}

impl Opening {
    /// Go on by one frame; whether another one is needed.
    fn advance(&mut self) -> bool {
        let dt = self.clock.tick();
        steps(dt, |dt| self.x.step(FORCE, dt));
        self.open = self.x.arrived(0.003, 0.05);
        !self.open
    }

    /// The point the window grows from.
    fn centre(&self) -> Point<Pixels> {
        let of = |from: Pixels, low: Pixels, high: Pixels| from.max(low).min(high);
        let middle = self.from.center();
        point(
            of(middle.x, self.at.left(), self.at.right()),
            of(middle.y, self.at.top(), self.at.bottom()),
        )
    }

    fn grown(&self) -> f32 {
        1.0 + (self.x.at - 1.0) * SHRINK
    }

    /// The part of the window that is seen, before it is scaled.
    fn seen(&self) -> Bounds<Pixels> {
        let q = self.x.at.clamp(0.0, 1.0);
        let across = 1.0 - (q * 1.5).min(1.0);
        let down = 1.0 - ((q - 0.12) / 0.88).clamp(0.0, 1.0);
        let (at, from) = (self.at, self.from);
        let most = |length: Pixels| (length - px(SEED)).max(px(0.0));
        let inset =
            |gap: Pixels, length: Pixels, share: f32| gap.max(px(0.0)).min(most(length)) * share;
        let (w, h) = (at.size.width, at.size.height);
        Bounds::from_corners(
            point(
                at.left() + inset(from.left() - at.left(), w, across),
                at.top() + inset(from.top() - at.top(), h, down),
            ),
            point(
                at.right() - inset(at.right() - from.right(), w, across),
                at.bottom() - inset(at.bottom() - from.bottom(), h, down),
            ),
        )
    }

    /// `bounds` scaled by `by` about the centre, in pixels of the screen.
    fn placed(&self, bounds: Bounds<Pixels>, by: f32) -> Bounds<ScaledPixels> {
        let centre = self.centre();
        let corner = |p: Point<Pixels>| centre + (p - centre) * by;
        Bounds::from_corners(corner(bounds.origin), corner(bounds.bottom_right())).scale(self.scale)
    }
}

struct Shown {
    bloom: Bloom,
    part: Part,
}

impl Shown {
    /// Where this moment puts the part.
    fn transform(&self) -> TransformationMatrix {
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

struct Motor {
    bloom: Bloom,
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let mut state = self.bloom.state.borrow_mut();
        if !state.open {
            if state.advance() {
                next_frame(window, cx);
            } else {
                // The window is painted once more, as itself.
                window.on_next_frame(|window, _| window.refresh());
            }
        }
        div().size_full()
    }
}

/// The place a window comes out of that nothing opened: the top of its middle.
pub(crate) fn top_of(at: Bounds<Pixels>) -> Bounds<Pixels> {
    let from = point(at.center().x - px(20.0), at.top());
    Bounds::new(from, size(px(40.0), px(36.0)))
}

#[cfg(test)]
#[path = "bloom_tests.rs"]
mod tests;
