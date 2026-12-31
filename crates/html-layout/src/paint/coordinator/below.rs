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
mod canvas;
pub(crate) mod copy;
mod list;
pub use canvas::canvas;
use copy::Place;
use list::List;

/// The boxes below the flow of one stacking context in this frame.
#[derive(Default)]
pub(crate) struct Below {
    base: Cell<PlaceBase>,
    /// The canvas of the document, painted before the boxes (`Canvas`).
    canvas: Cell<bool>,
    jobs: List<Job>,
}

/// The element of a box, shared with its place in the tree: a tree prepainted
/// again leaves the same element again.
pub(super) type Shared = Rc<Cell<Option<AnyElement>>>;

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
    open: List<Rc<Below>>,
    /// Every box left so far: how many contexts were open, and its place in
    /// the list of the innermost.
    left: List<(usize, usize)>,
    /// The copies of fragmentation stacks prepainting now, innermost last.
    copies: List<Rc<copy::Copy>>,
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
        if contexts.open.len() == 0 {
            drop(contexts.left.take());
        }
        contexts.open.push(self.clone());
    }

    /// The children of the innermost context have prepainted.
    #[inline(never)]
    pub(crate) fn leave(window: &Window) {
        if let Some(contexts) = window.render_context::<Contexts>() {
            contexts.open.pop();
        }
    }

    /// The boxes wait for the canvas under them.
    pub(super) fn under_canvas(&self) -> bool {
        self.canvas.get()
    }

    /// Paint the boxes, in the order of their keys.
    pub(crate) fn drain(&self, window: &mut Window, cx: &mut App) {
        let mut jobs = self.jobs.take();
        if jobs.is_empty() {
            return;
        }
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
        self.open.len() > 0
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
    let Some(below) = contexts.open.last() else {
        return false;
    };
    let open = contexts.open.len();
    let place = contexts.place(&below, open, window);
    contexts.left.push((open, below.jobs.len()));
    below.jobs.push(Job {
        key,
        source,
        place,
        record: None,
    });
    true
}

fn innermost(window: &Window) -> Option<Rc<Below>> {
    window.render_context::<Contexts>()?.open.last()
}

/// Before a block that is recorded prepaints.
pub(crate) fn mark(window: &Window) -> Mark {
    let contexts = window.render_context::<Contexts>();
    contexts.map_or(Mark(0, 0), |contexts| {
        Mark(contexts.left.len(), contexts.open.len())
    })
}

/// The boxes that left the block since `mark`: those of the contexts open
/// around it.
fn since(window: &Window, mark: &Mark, mut f: impl FnMut(&mut Job)) {
    let Some(contexts) = window.render_context::<Contexts>() else {
        return;
    };
    contexts.open.edit(|open| {
        contexts.left.edit(|left| {
            for &(depth, at) in left.get(mark.0..).unwrap_or_default() {
                if depth <= mark.1
                    && let Some(below) = open.get(depth - 1)
                {
                    below.jobs.edit(|jobs| jobs.iter_mut().nth(at).map(&mut f));
                }
            }
        });
    });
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
