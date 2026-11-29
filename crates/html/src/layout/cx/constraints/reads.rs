//! Width reads that determine whether a retained subtree can be replayed.

use super::WidthSink;
use std::cell::Cell;
use std::rc::Rc;

/// Read set of the widths of a subtree kept across frames (`layout::reuse`):
/// the subtree's build output stays valid under another available width
/// unless the build consumed a width that came from outside the subtree.
/// A value is *outside* while it is inherited (the child's context is a copy
/// of the parent's); a value the subtree sets itself (a definite own width,
/// a measured column) is its own, and any outside width it was computed from
/// was already read through an accessor. Like the revalidation selectors of
/// Servo's style sharing: what the build consulted is recorded, not guessed.
///
/// The set is in cells, so a flow can record the reads of each of its
/// children's builds in its own context, without a copy per child
/// (`BoxConstraints::track_widths_in_place`).
#[derive(Default)]
pub(super) struct WidthReads {
    pub(super) sink: Cell<Option<Rc<dyn WidthSink>>>,
    /// Every read, outside or not, of one build step, by accessor (`BoxConstraints::track_reads`).
    pub(super) any: Cell<Option<Rc<Cell<u8>>>>,
}

impl WidthReads {
    pub(super) fn note(&self, outside: bool, which: u8) {
        let any = self.any.take();
        if let Some(any) = &any {
            any.set(any.get() | which);
        }
        self.any.set(any);
        if !outside {
            return;
        }
        let sink = self.sink.take();
        if let Some(sink) = &sink {
            sink.note();
        }
        self.sink.set(sink);
    }

    pub(super) fn sink(&self) -> Option<Rc<dyn WidthSink>> {
        let sink = self.sink.take();
        self.sink.set(sink.clone());
        sink
    }
}

impl Clone for WidthReads {
    fn clone(&self) -> Self {
        let any = self.any.take();
        self.any.set(any.clone());
        Self {
            sink: Cell::new(self.sink()),
            any: Cell::new(any),
        }
    }
}

impl std::fmt::Debug for WidthReads {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WidthReads")
            .field("tracked", &self.sink().is_some())
            .finish()
    }
}
