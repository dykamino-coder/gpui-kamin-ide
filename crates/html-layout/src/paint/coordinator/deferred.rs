//! CSS wrappers переносят только paint, сохраняя layout/prepaint ребёнка.

use super::below::Shared;
use super::*;
use crate::hooks::{Hooked, Hooks, IntoHooked};
use gpui::{AnyElement, App, Bounds, IntoElement, LayoutId, Pixels};
use queue::{Inline, InlinePaint, Positioned, PositionedPaint};

pub(super) struct PositionedTag;
static POSITIONED: PositionedTag = PositionedTag;

/// A positioned root replayed from its native record (`paint::continuation`):
/// its paint needs only the captured window state, so it joins the positioned
/// phase of its stacking context even behind an opaque consumer.
pub(crate) struct ReplayTag;
pub(crate) static REPLAY: ReplayTag = ReplayTag;

pub(super) fn positioned(tag: &dyn std::any::Any) -> bool {
    tag.is::<PositionedTag>() || tag.is::<ReplayTag>()
}

/// Place of a positioned box among those of its stacking context (CSS 2.1
/// Appendix E steps 3, 8 and 9): its stack level, then the tree order.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord)]
pub struct PaintKey {
    pub level: i32,
    pub order: u64,
}

/// Level zero: `z-index: auto | 0`.
impl From<u64> for PaintKey {
    fn from(order: u64) -> Self {
        Self { level: 0, order }
    }
}

pub struct PaintLast {
    child: Option<AnyElement>,
    key: PaintKey,
    /// The box left itself to the context in prepaint: a negative level.
    below: Option<Shared>,
}
pub struct PaintInline {
    child: Option<AnyElement>,
}

impl PaintLast {
    /// Take the box back from the context: its tree is laid out or
    /// prepainted again.
    #[inline(never)]
    fn enter(&mut self) {
        if let Some(left) = self.below.take() {
            self.child = left.take();
        }
    }

    #[inline(never)]
    fn leave(&mut self, window: &Window) {
        if self.key.level >= 0 {
            return;
        }
        let Some(child) = self.child.take() else {
            return;
        };
        let child = Shared::new(Some(child).into());
        if below::leave(&child, self.key, window) {
            self.below = Some(child);
        } else {
            self.child = child.take();
        }
    }
}

impl PaintInline {
    fn enter(&mut self) {}
    fn leave(&mut self, _: &Window) {}
}

impl PaintLast {
    pub fn new(child: AnyElement) -> Self {
        Self {
            child: Some(child),
            key: PaintKey::default(),
            below: None,
        }
    }
    pub fn key(mut self, key: impl Into<PaintKey>) -> Self {
        self.key = key.into();
        self
    }
}
impl PaintInline {
    pub fn new(child: AnyElement) -> Self {
        Self { child: Some(child) }
    }
}

macro_rules! deferred {
    ($ty:ident, $tag:expr, $enqueue:expr, $behind:expr) => {
        impl Hooks for $ty {
            type Layout = ();
            type Prepaint = ();
            fn paint_boundary(&self) -> bool {
                false
            }
            fn paint_metadata(&self) -> Option<&dyn std::any::Any> {
                $tag
            }
            fn request_layout(&mut self, window: &mut Window, cx: &mut App) -> (LayoutId, ()) {
                self.enter();
                (
                    self.child
                        .as_mut()
                        .expect("unpainted CSS child")
                        .request_layout(window, cx),
                    (),
                )
            }
            fn prepaint(
                &mut self,
                _: Bounds<Pixels>,
                _: &mut (),
                window: &mut Window,
                cx: &mut App,
            ) {
                self.enter();
                if let Some(child) = self.child.as_mut() {
                    child.prepaint(window, cx);
                }
                self.leave(window);
            }
            fn paint(
                &mut self,
                _: Bounds<Pixels>,
                _: &mut (),
                _: &mut (),
                window: &mut Window,
                cx: &mut App,
            ) {
                if let Some(pass) = current(window).filter(|pass| pass.is_open(window)) {
                    if let Some(child) = self.child.take() {
                        ($enqueue)(self, child, &pass, window);
                    }
                } else if let Some(child) = self.child.take() {
                    if let Some(mut child) = ($behind)(self, child, window) {
                        child.paint(window, cx);
                        self.child = Some(child);
                    }
                }
            }
        }
        impl IntoElement for $ty {
            type Element = Hooked<Self>;
            fn into_element(self) -> Self::Element {
                self.into_hooked()
            }
        }
    };
}

deferred!(
    PaintLast,
    Some(&POSITIONED),
    |this: &PaintLast, child, pass: &CssPaintPass, window: &Window| {
        let (captures, record) = capture::claim_job(window, pass, this.key);
        pass.jobs.admit(Positioned {
            captures,
            record,
            ..Positioned::element(this.key, child, window.raster_paint_ctx(&pass.raster))
        });
    },
    |this: &PaintLast, child: AnyElement, window: &Window| {
        // Behind an opaque consumer only a replayed root may still join the
        // collector of its stacking context, in the same composition scope.
        let replayed = child
            .paint_metadata()
            .is_some_and(|tag| tag.is::<ReplayTag>());
        let Some(pass) = current(window).filter(|_| replayed) else {
            return Some(child);
        };
        let job = Positioned::element(this.key, child, window.raster_paint_ctx(&pass.raster));
        pass.jobs
            .admit_in(&window.paint_scope_id(), job)
            .map(|job| match job.paint {
                PositionedPaint::Element(child) => child,
                PositionedPaint::Replay(_) => unreachable!("the job was built here"),
            })
    }
);
deferred!(
    PaintInline,
    None,
    |_: &PaintInline, child, pass: &CssPaintPass, window: &Window| {
        let job = Inline {
            paint: InlinePaint::Element(child),
            context: window.raster_paint_ctx(&pass.raster),
            captures: capture::claim(window, pass),
        };
        pass.jobs.admit_inline(job);
    },
    |_: &PaintInline, child: AnyElement, _: &Window| Some(child)
);
