//! Boxes below the flow of their stacking context (CSS 2.1 Appendix E step 3).
//!
//! A box with a negative stack level paints right after the background and
//! borders of its context, before the walk of the context's children reaches
//! it. All prepaint comes before all paint, so the box leaves itself to the
//! context in prepaint, with the clips and the scroll node it lies in
//! (`gpui::PrepaintPlace`), and the context paints its list in the order of
//! the keys. An empty list costs one check.
//!
//! A block whose record takes such a box out of its output keeps the box's
//! paint with it (`Capture`) and leaves it to the context again when the
//! record is replayed.

use super::capture::{JobCapture, LineCapture, paint_below};
use super::*;
use gpui::{AnyElement, App, PlaceBase, PrepaintPlace};
use std::cell::RefCell;

/// The boxes below the flow of one stacking context in this frame.
#[derive(Default)]
pub(super) struct Below {
    base: Cell<PlaceBase>,
    jobs: RefCell<Vec<Job>>,
}

/// The element of a box, shared with its place in the tree: a tree prepainted
/// again leaves the same element again.
pub(super) type Shared = Rc<RefCell<Option<AnyElement>>>;

enum Source {
    Element(Shared),
    /// The paint of the last frame, clips and all.
    Replay(Rc<JobCapture>),
}

struct Job {
    key: PaintKey,
    source: Source,
    place: PrepaintPlace,
    /// Its paint for the records of the blocks around it.
    record: Option<Rc<JobCapture>>,
}

/// The stacking contexts whose children prepaint now, innermost last.
#[derive(Default)]
pub(super) struct Contexts(RefCell<Vec<Rc<Below>>>);

/// The boxes a block leaves to the context around it, for its record.
pub struct Capture {
    /// The record around: a box that leaves it too is in both.
    parent: Option<Rc<Capture>>,
    /// The contexts open around the block.
    depth: usize,
    jobs: RefCell<Vec<Rc<JobCapture>>>,
    /// A box whose paint a replay cannot place again.
    lost: Cell<bool>,
}

impl Below {
    /// The children of the context begin to prepaint.
    pub(super) fn enter(self: &Rc<Self>, window: &Window) {
        let Some(contexts) = window.render_context::<Contexts>() else {
            return;
        };
        // What a discarded prepaint left goes.
        drop(self.jobs.take());
        self.base.set(window.place_base());
        contexts.0.borrow_mut().push(self.clone());
    }

    /// The children of the innermost context have prepainted.
    pub(super) fn leave(window: &Window) {
        if let Some(contexts) = window.render_context::<Contexts>() {
            contexts.0.borrow_mut().pop();
        }
    }

    /// Paint the boxes, in the order of their keys.
    pub(super) fn drain(&self, window: &mut Window, cx: &mut App) {
        let mut jobs = self.jobs.take();
        jobs.sort_by_key(|job| job.key);
        for job in jobs {
            let Job {
                source,
                place,
                record,
                ..
            } = job;
            paint_below(record, window, |window| match source {
                Source::Element(child) => {
                    let child = child.take();
                    if let Some(mut child) = child {
                        window.with_prepaint_place(&place, |window| child.paint(window, cx));
                    }
                }
                Source::Replay(record) => record.replay(window),
            });
        }
    }
}

/// Leave `child`, just prepainted, to the context around it; false outside any.
pub(super) fn leave(child: &Shared, key: PaintKey, window: &Window) -> bool {
    push(Source::Element(child.clone()), key, window)
}

fn push(source: Source, key: PaintKey, window: &Window) -> bool {
    let Some(contexts) = window.render_context::<Contexts>() else {
        return false;
    };
    let contexts = contexts.0.borrow();
    let Some(below) = contexts.last() else {
        return false;
    };
    let place = window.prepaint_place(below.base.get());
    let owners = std::iter::successors(window.render_context::<Capture>(), |c| c.parent.clone())
        .take_while(|capture| contexts.len() <= capture.depth);
    let mut record = None;
    for owner in owners {
        // The commands of a scroller's content are ranges of its node, which
        // a copy outside the scroller's own does not give it.
        if place.scrolled() {
            owner.lost.set(true);
        }
        let record = record.get_or_insert_with(|| Rc::new(JobCapture::new(key)));
        owner.jobs.borrow_mut().push(record.clone());
    }
    below.jobs.borrow_mut().push(Job {
        key,
        source,
        place,
        record,
    });
    true
}

impl Capture {
    pub(super) fn complete(&self) -> bool {
        !self.lost.get() && self.jobs.borrow().iter().all(|job| job.complete())
    }

    pub(super) fn is_empty(&self) -> bool {
        self.jobs.borrow().is_empty()
    }
}

/// Prepaint a block and capture the boxes it leaves to the context around it.
pub fn capture<R>(window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> (R, Rc<Capture>) {
    let depth = window
        .render_context::<Contexts>()
        .map_or(0, |contexts| contexts.0.borrow().len());
    let capture = Rc::new(Capture {
        parent: window.render_context::<Capture>(),
        depth,
        jobs: RefCell::default(),
        lost: Cell::new(false),
    });
    let result = window.with_render_context(Some(capture.clone()), f);
    (result, capture)
}

/// Leave the boxes of `record`, a block replayed where it painted, to the
/// context around it: the same capture of this frame.
pub(crate) fn replay(window: &mut Window, record: &LineCapture) -> Rc<Capture> {
    capture(window, |window| {
        let Some(below) = record.below() else { return };
        for job in below.jobs.borrow().iter() {
            let left = push(Source::Replay(job.clone()), job.key(), window);
            debug_assert!(left, "a replayed box has the context it painted in");
        }
    })
    .1
}
