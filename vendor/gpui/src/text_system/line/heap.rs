//! KaminIDE patch: allocations reachable from an immutable wrapped line snapshot.

use super::*;

impl WrappedLine {
    /// Visit the line's shared layouts and owned buffers. The sink deduplicates
    /// shared allocations against the document and the window's text caches.
    pub fn heap_report(&self, sink: &mut crate::heap_report::HeapSink) {
        use crate::heap_report::{counted, vec};
        let path = "text/line-layouts";
        counted(sink, path, Arc::as_ptr(&self.layout));
        let wraps = &self.layout.wrap_boundaries;
        if wraps.spilled() {
            sink(path, wraps.as_ptr().cast(), wraps.capacity() * size_of::<WrapBoundary>());
        }
        vec(sink, path, &self.decoration_runs);
        let layout = &self.layout.unwrapped_layout;
        counted(sink, path, Arc::as_ptr(layout));
        vec(sink, path, &layout.runs);
        for run in &layout.runs {
            vec(sink, path, &run.glyphs);
        }
    }
}
