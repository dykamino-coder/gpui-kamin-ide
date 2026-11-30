//! Cached ancestor copies carry a host record into the rendered frame.

use super::*;
use std::cell::{Cell, RefCell};

/// A host record's ranges after consecutive, one-to-one cached copies.
#[derive(Clone)]
pub struct RetainedContinuity(Rc<Continuity>);

pub(super) struct Continuity {
    window: AnyWindowHandle,
    prepaint: RefCell<RetainedPrepaint>,
    paint: RefCell<RetainedPaint>,
    prepaint_serial: Cell<u64>,
    paint_serial: Cell<u64>,
}

impl RetainedContinuity {
    /// The record is still in the rendered frame of this window.
    pub fn is_previous(&self, window: &Window) -> bool {
        self.0.window == window.window_handle()
            && self.0.prepaint_serial.get().checked_add(1) == Some(window.frame_serial())
            && self.0.paint_serial.get() == self.0.prepaint_serial.get()
    }

    /// Restore the copied ranges, returning whether their slots moved. The
    /// host then invalidates nested ranges it did not register for continuity.
    pub fn restore(&self, window: &Window, prepaint: &mut RetainedPrepaint, paint: &mut RetainedPaint) -> bool {
        if !self.is_previous(window) {
            return false;
        }
        let (pre, ink) = (self.0.prepaint.borrow(), self.0.paint.borrow());
        let moved = prepaint.0 != pre.0 || paint.range != ink.range;
        *prepaint = pre.clone();
        *paint = ink.clone();
        moved
    }
}

fn contains<const N: usize>(start: [u32; N], end: [u32; N], a: [u32; N], b: [u32; N]) -> bool {
    (0..N).all(|i| start[i] <= a[i] && a[i] <= b[i] && b[i] <= end[i])
}

/// Only an equal-length copy in every index space can rebase an inner range.
fn mapped<const N: usize>(old: Range<[u32; N]>, new: Range<[u32; N]>, inner: Range<[u32; N]>) -> Option<Range<[u32; N]>> {
    if !contains(old.start, old.end, inner.start, inner.end)
        || !(0..N).all(|i| new.start[i] <= new.end[i] && old.end[i] - old.start[i] == new.end[i] - new.start[i])
    {
        return None;
    }
    let map = |edge: [u32; N]| std::array::from_fn(|i| new.start[i] + (edge[i] - old.start[i]));
    Some(map(inner.start)..map(inner.end))
}

fn adjacent(serial: &Cell<u64>, now: u64) -> bool {
    serial.get().checked_add(1) == Some(now)
}

impl Window {
    /// Track a completed record without owning it beyond the host's lifetime.
    pub fn retain_continuity(&mut self, prepaint: &RetainedPrepaint, paint: &RetainedPaint) -> RetainedContinuity {
        self.retained_continuity.retain(|record| record.strong_count() != 0);
        let record = Rc::new(Continuity {
            window: Window::window_handle(self),
            prepaint: RefCell::new(prepaint.clone()),
            paint: RefCell::new(paint.clone()),
            prepaint_serial: Cell::new(self.frame_serial()),
            paint_serial: Cell::new(self.frame_serial()),
        });
        self.retained_continuity.push(Rc::downgrade(&record));
        RetainedContinuity(record)
    }

    pub(super) fn carry_retained_prepaint(&self, range: &Range<PrepaintStateIndex>, landed: Range<PrepaintStateIndex>) {
        let (start, end) = (range.start.pack(), range.end.pack());
        let (here, there) = (landed.start.pack(), landed.end.pack());
        for record in self.retained_continuity.iter().filter_map(std::rc::Weak::upgrade) {
            if !adjacent(&record.prepaint_serial, self.frame_serial()) {
                continue;
            }
            let mut pre = record.prepaint.borrow_mut();
            let (a, b) = (pre.0.start, pre.0.end);
            let lines = if self.text_system.preserves_layout_prefix(&pre.range().end.line_layout_index) {
                Some(a.1..b.1)
            } else {
                mapped(start.1..end.1, here.1..there.1, a.1..b.1)
                    .filter(|_| start.1[0] == here.1[0])
            };
            if let Some(lines) = lines
                && let Some(mapped) = mapped(start.0..end.0, here.0..there.0, a.0..b.0) {
                pre.0 = PackedPrepaintIndex(mapped.start, lines.start)..PackedPrepaintIndex(mapped.end, lines.end);
                record.prepaint_serial.set(self.frame_serial());
            }
        }
    }

    pub(super) fn carry_retained_paint(&self, range: &Range<PaintIndex>, landed: Range<PaintIndex>) {
        // Layers and relabeled groups have another scene/group index space.
        if self.replay_source().is_some() || self.next_frame.scene.relabel != 0 {
            return;
        }
        let (start, end) = (range.start.pack(), range.end.pack());
        let (here, there) = (landed.start.pack(), landed.end.pack());
        for record in self.retained_continuity.iter().filter_map(std::rc::Weak::upgrade) {
            if !adjacent(&record.paint_serial, self.frame_serial()) {
                continue;
            }
            let mut paint = record.paint.borrow_mut();
            let (mut a, mut b) = (paint.range.start, paint.range.end);
            if !paint.groups().is_empty() {
                continue;
            }
            let lines = if self.text_system.preserves_layout_prefix(&paint.range().end.line_layout_index) {
                Some(a.line..b.line)
            } else {
                mapped(start.line..end.line, here.line..there.line, a.line..b.line)
                    .filter(|_| start.line[0] == here.line[0])
            };
            let Some(lines) = lines else { continue };
            let Some(words) = mapped(start.words..end.words, here.words..there.words, a.words..b.words) else { continue };
            #[cfg(any(test, feature = "test-support"))]
            {
                let Some(bounds) = mapped([start.debug_bounds_index]..[end.debug_bounds_index], [here.debug_bounds_index]..[there.debug_bounds_index], [a.debug_bounds_index]..[b.debug_bounds_index]) else { continue };
                a.debug_bounds_index = bounds.start[0];
                b.debug_bounds_index = bounds.end[0];
            }
            // The record lies in the copy only when its hit entries do: equal
            // empty command and state ranges of neighbours do not tell them apart.
            let hits = &self.rendered_frame.scene.hits;
            let edge = |x: [u32; 2]| (x[0], x[1]);
            if !hits.holds(edge(start.hits)..edge(end.hits), edge(a.hits)..edge(b.hits)) {
                continue;
            }
            // The copy's entries all stand before its first command, after
            // what stood there, in their order: an edge lies as far into them.
            let stand = |x: [u32; 2]| [here.hits[0], here.hits[1] + hits.between(edge(start.hits), edge(x))];
            (a.hits, b.hits) = (stand(a.hits), stand(b.hits));
            a.words = words.start;
            b.words = words.end;
            a.line = lines.start;
            b.line = lines.end;
            paint.range = a..b;
            record.paint_serial.set(self.frame_serial());
        }
    }
}

#[cfg(test)]
mod hits_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_frame_expires_continuity_permanently() {
        let serial = Cell::new(7);
        assert!(adjacent(&serial, 8));
        serial.set(8);
        assert!(!adjacent(&serial, 10));
        assert!(!adjacent(&serial, 11));
    }

    #[test]
    fn a_copy_rebases_only_contained_equal_length_ranges() {
        assert_eq!(mapped([1, 3]..[9, 7], [5, 0]..[13, 4], [2, 4]..[9, 5]), Some([6, 1]..[13, 2]));
        assert!(mapped([1, 3]..[9, 7], [5, 0]..[12, 4], [2, 4]..[9, 5]).is_none());
        assert!(mapped([1, 3]..[9, 7], [5, 0]..[13, 4], [2, 2]..[9, 5]).is_none());
        assert!(mapped([1, 3]..[9, 7], [5, 0]..[13, 4], [2, 4]..[9, 8]).is_none());
    }
}
