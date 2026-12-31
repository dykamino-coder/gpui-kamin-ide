//! A window of the program comes out of the thing that opened it: first along
//! one side, then along the other. While it opens, its content is one kept image
//! of which every frame shows a larger part (`Window::paint_live_group`): nothing
//! of it or of the window behind it is drawn anew. When it is open the image is the
//! window as it is painted without it, and the next ordinary frame paints that.

mod shown;

use super::spring::{Spring, steps};
use super::{Clock, go};
use gpui::prelude::*;
use gpui::{
    AnyElement, Bounds, Context, Pixels, Point, ScaledPixels, Window, div, point, px, size,
};
pub(crate) use shown::Observation;
use shown::Shown;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

const FORCE: (f32, f32) = (420.0, 27.0);
/// The size of what is seen first.
const SEED: f32 = 24.0;
/// How much smaller the content is at the start.
const SHRINK: f32 = 0.16;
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
    /// Something counts its frames (`motion::go`).
    runs: bool,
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
            open: super::large_at_once(),
            runs: false,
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
        // Div hitboxes already occupy their final places. Capture before the
        // content installs mouse-down actions (including pending clicks).
        // Live frames reuse these listeners, so consult the spring at input
        // time. No timer or layout pass is needed to arm the finished sheet.
        if part == Part::Content {
            let state = self.state.clone();
            window.on_mouse_event(move |e: &gpui::MouseDownEvent, phase, window, cx| {
                if phase.capture() && state.borrow().blocks_press(e.position) {
                    window.prevent_default();
                    cx.stop_propagation();
                }
            });
        }
        let effect = Shown {
            bloom: self.clone(),
            part,
            footprint: Default::default(),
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
    fn blocks_press(&self, at: Point<Pixels>) -> bool {
        !self.open && self.at.contains(&at)
    }

    /// The first tick counts too. A transparent first frame paid for
    /// the entire group without showing any part of the opening.
    fn begin(&mut self) -> bool {
        if self.open || self.runs {
            return false;
        }
        self.runs = true;
        self.advance()
    }

    /// Go on by one frame; whether another one is needed.
    fn advance(&mut self) -> bool {
        let dt = self.clock.tick();
        self.go_on(dt)
    }

    fn go_on(&mut self, dt: f32) -> bool {
        steps(dt, |dt| self.x.step(FORCE, dt));
        // The first crossing already exposes every pixel. Settle there:
        // overshooting scales the whole page and softens resting text again.
        self.open = self.x.at >= self.x.to;
        if self.open {
            self.x.rest();
        }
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

struct Motor {
    bloom: Bloom,
}

impl Render for Motor {
    fn render(&mut self, window: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        let mut state = self.bloom.state.borrow_mut();
        if state.begin() {
            // It may be closed before it has opened.
            let opening = Rc::downgrade(&self.bloom.state);
            go(window, move |_| {
                (opening.upgrade()).is_some_and(|state| state.borrow_mut().advance())
            });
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
