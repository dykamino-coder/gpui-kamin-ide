//! The benchmark's full build/layout/prepaint input, without retained-frame reuse.

use super::Document;
use gpui::AnyElement;

impl Document {
    /// Bytes of one reference to the accepted pass's canonical fragment geometry.
    pub fn layout_bench_fragment_size() -> usize {
        size_of::<kamin_layout::layout::retained::pass::BoxFragment>()
    }
    /// Run the production document pass and report its four principal phases.
    /// Total time must also include deferred prepaint and atomic publication.
    pub fn measure_layout_pass(
        &self,
        opts: &crate::RenderOpts,
        place: &gpui::ElementPlace,
        window: &mut gpui::Window,
        cx: &mut gpui::App,
    ) -> Result<
        (
            std::rc::Rc<kamin_layout::layout::retained::pass::LayoutPass>,
            [std::time::Duration; 4],
        ),
        &'static str,
    > {
        let mut phases = Default::default();
        let pass = self.layout_pass_timed(opts, place, window, cx, &mut phases)?;
        Ok((pass, phases))
    }
    /// Build the complete document for an isolated layout/prepaint benchmark.
    /// The caller must enter `Window::with_layout_prepaint` before building.
    pub fn build_layout_bench(&self, opts: &crate::RenderOpts) -> AnyElement {
        self.layout_root(opts)
    }

    /// Live retained boxes and the fixed sizes of their record and layout slot.
    /// Heap owners report separately the buffers and shared values they retain.
    pub fn layout_bench_storage(&self) -> (usize, usize, usize) {
        (
            self.state.boxes.borrow().live_count(),
            size_of::<kamin_layout::document::boxes::BoxRecord>(),
            size_of::<kamin_layout::layout::retained::LayoutSlot>(),
        )
    }
}
