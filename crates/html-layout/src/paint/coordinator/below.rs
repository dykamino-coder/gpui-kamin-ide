//! Boxes below the flow of their stacking context (CSS 2.1 Appendix E step 3).
//!
//! A box with a negative stack level paints right after the background and
//! borders of its context, before the walk of the context's children reaches
//! it. All prepaint comes before all paint, so the box leaves itself to the
//! context in prepaint, with the clips and the scroll node it lies in
//! (`gpui::PrepaintPlace`), and the context paints its list in the order of
//! the keys. An empty list costs one check.
//!
//! The record of a block takes the boxes that left the block with it
//! (`Left`): what the lists around it grew by while it prepainted. A replayed
//! block leaves their paint to the context again.

use super::capture::{JobCapture, LineCapture, paint_below};
use super::*;
use gpui::{AnyElement, App, PlaceBase, PrepaintPlace};
use std::cell::RefCell;
pub(crate) mod copy;
use copy::Place;

/// The boxes below the flow of one stacking context in this frame.
#[derive(Default)]
pub(crate) struct Below {
    base: Cell<PlaceBase>,
    /// The canvas of the document, painted before the boxes (`Canvas`).
    canvas: Cell<bool>,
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
    place: Place,
    /// Its paint for the records of the blocks it left.
    record: Option<Rc<JobCapture>>,
}

/// The stacking contexts whose children prepaint now.
#[derive(Default)]
pub(super) struct Contexts {
    /// Innermost last.
    open: RefCell<Vec<Rc<Below>>>,
    /// Every box left so far: how many contexts were open, and its place in
    /// the list of the innermost.
    left: RefCell<Vec<(usize, usize)>>,
    /// The copies of fragmentation stacks prepainting now, innermost last.
    copies: RefCell<Vec<Rc<copy::Copy>>>,
}

/// The boxes left and the contexts open before a block prepaints.
pub(crate) struct Mark(usize, usize);

/// The boxes a block left to the contexts around it, for its record.
pub(crate) struct Left {
    jobs: Vec<Rc<JobCapture>>,
    /// The paint of a box cannot be placed again: the commands of a scroller's
    /// content are ranges of its node, which a copy outside it does not give.
    lost: bool,
}

impl Below {
    /// The children of the context begin to prepaint.
    #[inline(never)]
    pub(crate) fn enter(self: &Rc<Self>, window: &Window) {
        let Some(contexts) = window.render_context::<Contexts>() else {
            return;
        };
        // What a discarded prepaint left goes.
        drop(self.jobs.take());
        self.canvas.set(false);
        self.base.set(window.place_base());
        let mut open = contexts.open.borrow_mut();
        if open.is_empty() {
            contexts.left.borrow_mut().clear();
        }
        open.push(self.clone());
    }

    /// The children of the innermost context have prepainted.
    #[inline(never)]
    pub(crate) fn leave(window: &Window) {
        if let Some(contexts) = window.render_context::<Contexts>() {
            contexts.open.borrow_mut().pop();
        }
    }

    /// The boxes wait for the canvas under them.
    pub(super) fn under_canvas(&self) -> bool {
        self.canvas.get()
    }

    /// Paint the boxes, in the order of their keys.
    pub(crate) fn drain(&self, window: &mut Window, cx: &mut App) {
        if self.jobs.borrow().is_empty() {
            return;
        }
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
                        place.paint(&mut |window, cx| child.paint(window, cx), window, cx);
                    }
                }
                Source::Replay(record) => record.replay(window),
            });
        }
    }
}

impl Contexts {
    /// A stacking context is prepainting its children.
    pub(super) fn is_open(&self) -> bool {
        !self.open.borrow().is_empty()
    }
}

/// Prepaint content whose boxes keep to their places in the tree: a source of
/// continued roots, which no context around it paints.
pub(crate) fn outside<R>(window: &mut Window, f: impl FnOnce(&mut Window) -> R) -> R {
    window.with_render_context::<Contexts, R>(None, f)
}

/// Leave `child`, just prepainted, to the context around it; false outside any.
pub(super) fn leave(child: &Shared, key: PaintKey, window: &Window) -> bool {
    push(Source::Element(child.clone()), key, window)
}

fn push(source: Source, key: PaintKey, window: &Window) -> bool {
    let Some(contexts) = window.render_context::<Contexts>() else {
        return false;
    };
    let open = contexts.open.borrow();
    let Some(below) = open.last() else {
        return false;
    };
    let place = contexts.place(below, open.len(), window);
    let mut jobs = below.jobs.borrow_mut();
    contexts.left.borrow_mut().push((open.len(), jobs.len()));
    jobs.push(Job {
        key,
        source,
        place,
        record: None,
    });
    true
}

fn innermost(window: &Window) -> Option<Rc<Below>> {
    let contexts = window.render_context::<Contexts>()?;
    let innermost = contexts.open.borrow().last().cloned();
    innermost
}

/// Before a block that is recorded prepaints.
pub(crate) fn mark(window: &Window) -> Mark {
    let contexts = window.render_context::<Contexts>();
    contexts.map_or(Mark(0, 0), |contexts| {
        Mark(contexts.left.borrow().len(), contexts.open.borrow().len())
    })
}

/// The boxes that left the block since `mark`: those of the contexts open
/// around it.
fn since(window: &Window, mark: &Mark, mut f: impl FnMut(&mut Job)) {
    let Some(contexts) = window.render_context::<Contexts>() else {
        return;
    };
    let open = contexts.open.borrow();
    let left = contexts.left.borrow();
    for &(depth, at) in left.get(mark.0..).unwrap_or_default() {
        if depth <= mark.1
            && let Some(below) = open.get(depth - 1)
            && let Some(job) = below.jobs.borrow_mut().get_mut(at)
        {
            f(job);
        }
    }
}

/// A box left the block prepainted since `mark`.
pub(crate) fn any_left(window: &Window, mark: &Mark) -> bool {
    let mut any = false;
    since(window, mark, |_| any = true);
    any
}

/// The boxes that left the block prepainted since `mark`; `None`: none did.
pub(crate) fn left(window: &Window, mark: &Mark) -> Option<Rc<Left>> {
    let mut left = Left {
        jobs: Vec::new(),
        lost: false,
    };
    since(window, mark, |job| {
        left.lost |= job.place.scrolled();
        let record = (job.record).get_or_insert_with(|| Rc::new(JobCapture::new(job.key)));
        left.jobs.push(record.clone());
    });
    (!left.jobs.is_empty()).then(|| Rc::new(left))
}

impl Left {
    pub(super) fn complete(&self) -> bool {
        !self.lost && self.jobs.iter().all(|job| job.complete())
    }
}

/// Leave the boxes of `record`, a block replayed where it painted, to the
/// context around it: the same boxes for the record of this frame.
pub(crate) fn replay(window: &Window, record: &LineCapture) -> Option<Rc<Left>> {
    let old = record.below()?;
    let mark = mark(window);
    for job in &old.jobs {
        let left = push(Source::Replay(job.clone()), job.key(), window);
        debug_assert!(left, "a replayed box has the context it painted in");
    }
    left(window, &mark)
}

/// The canvas of a document: under the boxes with a negative level of the
/// root stacking context (CSS 2.1 Appendix E steps 1 to 3, §14.2).
pub(super) struct Canvas {
    pub(super) child: AnyElement,
    pub(super) below: Option<Rc<Below>>,
}

impl crate::hooks::Wrap for Canvas {
    fn paint_boundary(&self) -> bool {
        false
    }

    fn child(&mut self) -> &mut AnyElement {
        &mut self.child
    }

    fn prepaint(&mut self, _: gpui::Bounds<gpui::Pixels>, window: &mut Window, cx: &mut App) {
        self.child.prepaint(window, cx);
        self.below = innermost(window);
        if let Some(below) = &self.below {
            below.canvas.set(true);
        }
    }

    fn paint(&mut self, _: gpui::Bounds<gpui::Pixels>, window: &mut Window, cx: &mut App) {
        self.child.paint(window, cx);
        if let Some(below) = self.below.take() {
            below.drain(window, cx);
        }
    }
}

/// `child` paints the canvas of the document around it.
pub fn canvas(child: AnyElement) -> AnyElement {
    use crate::hooks::IntoHooked;
    Canvas { child, below: None }.hooked()
}
