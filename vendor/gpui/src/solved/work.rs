//! KaminIDE patch: the layout work of this thread's engines and of the
//! solved-layout modes (`crate::solved`), for a host's frame journal. Plain
//! thread-local adds; a journal keeps differences (`LayoutWork::since`).

use std::cell::Cell;

/// Totals since the thread started.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LayoutWork {
    /// Taffy nodes made by requests (new or recycled storage, not claimed).
    pub nodes_created: u64,
    /// Measure function runs for a performed layout of a leaf.
    pub measures_performed: u64,
    /// Measure function runs for a size probe (intrinsic sizing).
    pub measures_probed: u64,
    /// Layout passes (`compute_layout`) of any engine.
    pub layouts: u64,
    /// Requests a serving window answered with a stub, no Taffy node.
    pub solved_nodes: u64,
    /// Geometry and layout reads a serving window answered from its record.
    pub solved_hits: u64,
    /// Reads the record had no answer for: a render error, never a layout.
    pub solved_misses: u64,
    /// Live flow states that differ from their detached fragment outputs.
    pub flow_output_mismatches: u64,
}

impl LayoutWork {
    /// The work from `before` to `self`.
    pub fn since(&self, before: &Self) -> Self {
        let d = |a: u64, b: u64| a.wrapping_sub(b);
        Self {
            nodes_created: d(self.nodes_created, before.nodes_created),
            measures_performed: d(self.measures_performed, before.measures_performed),
            measures_probed: d(self.measures_probed, before.measures_probed),
            layouts: d(self.layouts, before.layouts),
            solved_nodes: d(self.solved_nodes, before.solved_nodes),
            solved_hits: d(self.solved_hits, before.solved_hits),
            solved_misses: d(self.solved_misses, before.solved_misses),
            flow_output_mismatches: d(self.flow_output_mismatches, before.flow_output_mismatches),
        }
    }
}

std::thread_local! {
    static WORK: Cell<LayoutWork> = Cell::new(LayoutWork::default());
    /// The first misses since the last `take_solved_misses`, described.
    static MISSES: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// The misses kept for a report.
const MISSES_KEPT: usize = 16;

/// Count a miss of a serving window and keep its description (`describe`)
/// among the first ones.
pub(crate) fn miss(describe: impl FnOnce() -> String) {
    count(|w| w.solved_misses += 1);
    MISSES.with(|m| {
        let mut m = m.borrow_mut();
        if m.len() < MISSES_KEPT {
            m.push(describe());
        }
    });
}

/// The first reads a serving window missed since the last call, described
/// (what was read, of which name at which pass): why a frame is not served.
pub fn take_solved_misses() -> Vec<String> {
    MISSES.with(|m| std::mem::take(&mut *m.borrow_mut()))
}

/// This thread's layout work so far.
pub fn layout_work() -> LayoutWork {
    WORK.with(Cell::get)
}

pub(crate) fn count(f: impl FnOnce(&mut LayoutWork)) {
    WORK.with(|cell| {
        let mut work = cell.get();
        f(&mut work);
        cell.set(work);
    });
}

#[cfg(test)]
mod tests {
    #[test]
    fn work_since_is_the_difference() {
        let before = super::layout_work();
        super::count(|w| {
            w.nodes_created += 2;
            w.solved_misses += 1;
        });
        let d = super::layout_work().since(&before);
        assert_eq!((d.nodes_created, d.solved_misses, d.layouts), (2, 1, 0));
    }
}
