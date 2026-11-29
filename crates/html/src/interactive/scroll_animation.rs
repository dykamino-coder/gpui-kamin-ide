//! One trajectory owner per scrollport: input sets goals, vsync moves the handle.

mod coverage;
mod driver;
mod motion;
pub(crate) use coverage::Tracker;
use gpui::{App, Pixels, Point, ScrollHandle, Window, point, px};
use motion::Motion;
pub(crate) use motion::Source;
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

/// CSSOM View behavior for scrollTo/scrollBy/scrollIntoView and native inputs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ScrollBehavior {
    #[default]
    Auto,
    Instant,
    Smooth,
}

/// Persistent controller carried by the native scroll area's layout state.
#[derive(Clone)]
pub struct Scroll(Rc<State>);
struct State {
    owner: Cell<Option<gpui::EntityId>>,
    handle: ScrollHandle,
    extent: RefCell<Option<super::scroll_extent::Frame>>,
    motion: RefCell<Option<Motion>>,
    smooth: Cell<bool>,
    pending: Cell<bool>,
    last: Cell<Point<Pixels>>,
    tracker: Rc<Tracker>,
}

impl Scroll {
    pub(crate) fn new(handle: ScrollHandle, tracker: Rc<Tracker>) -> Self {
        let scroll = Self(Rc::new(State {
            owner: Cell::new(None),
            last: Cell::new(handle.offset()),
            handle,
            extent: RefCell::new(None),
            tracker,
            motion: RefCell::new(None),
            smooth: Cell::new(false),
            pending: Cell::new(false),
        }));
        scroll.0.tracker.register(&scroll.0);
        scroll
    }

    /// CSS scrolling uses the overflow measured for this box, rather than the
    /// native proxy child bounds (which include implementation geometry).
    pub(crate) fn set_extent(&self, extent: Option<super::scroll_extent::Frame>) {
        self.0.extent.replace(extent);
    }

    pub(crate) fn set_smooth(&self, smooth: bool) {
        self.0.smooth.set(smooth);
    }

    pub(crate) fn bind_owner(&self, window: &Window) {
        self.0.owner.set(window.current_view_opt());
    }

    fn refresh(&self, window: &mut Window) {
        if let Some(owner) = self.0.owner.get() {
            window.refresh_view(owner);
        } else {
            window.refresh();
        }
    }

    fn now(&self, cx: &App) -> Duration {
        self.0.tracker.now(cx)
    }

    pub(crate) fn target(&self) -> Point<Pixels> {
        self.0
            .motion
            .borrow()
            .as_ref()
            .map_or_else(|| self.0.handle.offset(), |m| pixels(m.target))
    }

    pub(crate) fn cancel(&self) {
        self.0.motion.replace(None);
    }

    pub(crate) fn to(
        &self,
        target: Point<Pixels>,
        behavior: ScrollBehavior,
        source: Source,
        window: &mut Window,
        cx: &App,
    ) -> bool {
        let target = self.clamp(target);
        let changed = target != self.target();
        let animated = !cx.reduce_motion()
            && match behavior {
                ScrollBehavior::Instant => false,
                ScrollBehavior::Smooth => true,
                ScrollBehavior::Auto => self.0.smooth.get(),
            };
        if !animated {
            let moved = target != self.0.handle.offset();
            self.cancel();
            self.0.handle.set_offset(target);
            self.0.last.set(target);
            if moved {
                self.refresh(window);
            }
            return changed || moved;
        }
        if !changed {
            return false;
        }
        let now = self.now(cx);
        let old = self.0.motion.borrow_mut().take();
        let sample = old
            .as_ref()
            .filter(|_| self.0.last.get() == self.0.handle.offset())
            .map(|m| m.sample(now));
        let (start, velocity) = sample.map_or((numbers(self.0.handle.offset()), [0.; 2]), |s| {
            (s.position, s.velocity)
        });
        let motion = Motion::new(start, velocity, numbers(target), now, source);
        self.0.last.set(self.0.handle.offset());
        self.0.motion.replace(Some(motion));
        self.schedule(window);
        true
    }

    pub(crate) fn clamp(&self, offset: Point<Pixels>) -> Point<Pixels> {
        // The native proxy projects the CSS extent into its child coordinate
        // space. Intersect the two ranges: padding cannot extend CSS overflow,
        // and a target cannot exceed the endpoint that native prepaint retains.
        let native = self.0.handle.max_offset();
        let max = self.0.extent.borrow().as_ref().map_or(native, |extent| {
            let [x, y] = extent.range();
            point(px(x).min(native.x), px(y).min(native.y))
        });
        point(
            offset.x.clamp(-max.x, px(0.)),
            offset.y.clamp(-max.y, px(0.)),
        )
    }
}

fn numbers(p: Point<Pixels>) -> [f64; 2] {
    [f32::from(p.x) as f64, f32::from(p.y) as f64]
}
fn pixels(p: [f64; 2]) -> Point<Pixels> {
    point(px(p[0] as f32), px(p[1] as f32))
}
