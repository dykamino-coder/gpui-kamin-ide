//! Opt-in evidence of retained scrolling on the actual window paint path.

use std::cell::Cell;

/// Reasons and work counted by the scroll raster path, in stable order.
pub const SCROLL_RASTER_NAMES: [&str; 10] = [
    "retained",
    "depth",
    "projection",
    "unsupported",
    "run",
    "context",
    "replayed_primitives",
    "full_raster",
    "strip_raster",
    "raster_primitives",
];

thread_local! {
    static COUNTS: Cell<[u64; SCROLL_RASTER_NAMES.len()]> = const { Cell::new([0; SCROLL_RASTER_NAMES.len()]) };
}

/// Counter checkpoint for an explicitly enabled profiler reader.
pub fn scroll_raster_counters() -> [u64; SCROLL_RASTER_NAMES.len()] {
    COUNTS.get()
}

pub(crate) fn note(index: usize, count: usize) {
    if crate::profiler::trace_enabled() {
        COUNTS.set({
            let mut counts = COUNTS.get();
            counts[index] = counts[index].wrapping_add(count as u64);
            counts
        });
    }
}
