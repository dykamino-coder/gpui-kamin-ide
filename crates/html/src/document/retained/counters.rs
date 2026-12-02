//! Counters of the retained frame and of replayed blocks, read by tests and diagnostics.

use crate::Document;

impl Document {
    /// How many times the frame was built and how many times it was replayed (`render_viewport`).
    pub fn retained_frames(&self) -> (u64, u64) {
        (self.retained.builds.get(), self.retained.replays.get())
    }

    /// Blocks of the root flow: recorded, skipped off screen, and frames built
    /// again after a missed screen check (`layout::reuse`).
    pub fn reused_blocks(&self) -> (u64, u64, u64) {
        let stats = self.reuse.stats.get();
        (stats.recorded, stats.skipped, stats.rebuilt_frames)
    }

    /// Blocks wrapped for recording so far (`layout::reuse::recorder`).
    #[cfg(test)]
    pub(crate) fn tracked_blocks(&self) -> u64 {
        self.reuse.stats.get().tracked
    }

    /// Blocks of the root flow replayed on screen without a build.
    pub fn replayed_blocks(&self) -> u64 {
        self.reuse.stats.get().replayed
    }

    /// Blocks wrapped for a subtree replay record so far (`layout::reuse::replay`).
    #[cfg(test)]
    pub(crate) fn replay_tracked_blocks(&self) -> u64 {
        self.reuse.stats.get().replay_tracked
    }

    /// Of `replayed_blocks`, those whose layout subtree was claimed whole.
    #[cfg(test)]
    pub(crate) fn replayed_subtrees(&self) -> u64 {
        self.reuse.stats.get().subtrees
    }

    /// Why the frame was built instead of replayed since the last call: the
    /// counter name of each reason and its count (`record::FrameMiss`).
    pub fn take_frame_misses(&self) -> Vec<(String, u64)> {
        self.retained.take_misses()
    }

    /// The root scroller's largest offset (CSS px, positive down), as of its last layout.
    pub fn root_scroll_max(&self) -> Option<(f32, f32)> {
        let max = self.state.root_scroll.as_ref()?.handle.max_offset();
        Some((f32::from(max.x), f32::from(max.y)))
    }

    /// A diagnostic wheel target beside the root bar in its visible content.
    /// Normal input routing and scroll offsets are unchanged.
    #[cfg(feature = "engine-bench")]
    pub fn root_scroll_wheel_position(&self, window: &gpui::Window) -> Option<(f32, f32)> {
        let root = self.state.root_scroll.as_ref()?;
        let bars = root.bars.borrow();
        let point = bars.as_ref()?.wheel_position(window)?;
        Some((f32::from(point.x), f32::from(point.y)))
    }

    /// Open the root scroller at `(x, y)` CSS px from the top left (a fresh
    /// document compared with a scrolled one, engine-bench scroll mode).
    pub fn set_root_scroll_offset(&self, (x, y): (f32, f32)) {
        if let Some(root) = self.state.root_scroll.as_ref() {
            root.handle
                .set_offset(gpui::point(gpui::px(-x), gpui::px(-y)));
        }
    }

    /// Elements of box contents replayed at any depth (`layout::reuse::content`).
    pub fn replayed_contents(&self) -> u64 {
        self.reuse.stats.get().contents
    }

    /// The block reuse counters by name, for the journal's per-frame
    /// difference (`why::Report`): which blocks a built frame recorded,
    /// skipped, replayed or laid out from a kept subtree.
    pub(crate) fn block_counts(&self) -> Vec<(&'static str, u64)> {
        let s = self.reuse.stats.get();
        let refused = crate::layout::reuse::REFUSALS.iter().zip(s.refused);
        let refused = refused.map(|(name, n)| (*name, n));
        let built = crate::layout::reuse::BUILT.iter().zip(s.built);
        let unsealed = crate::layout::reuse::UNSEALED.iter().zip(s.unsealed);
        let refused = refused
            .chain(built.map(|(name, n)| (*name, n)))
            .chain(unsealed.map(|(name, n)| (*name, n)));
        let [screen, far] = s.stand_ins_refused;
        [
            ("tracked", s.tracked),
            ("recorded", s.recorded),
            ("skipped", s.skipped),
            ("replayed", s.replayed),
            ("subtrees", s.subtrees),
            ("far", s.far),
            ("contents", s.contents),
            ("refused_frames", s.rebuilt_frames),
            ("stand_ins_refused_screen", screen),
            ("stand_ins_refused_far", far),
        ]
        .into_iter()
        .chain(refused)
        .collect()
    }

    /// The box tree's census for the journal (`why::shape`).
    pub(crate) fn box_census(&self) -> [usize; 3] {
        self.state.boxes.borrow().census()
    }

    /// Far blocks laid out from their kept layout subtree (`layout::reuse::far`).
    #[cfg(test)]
    pub(crate) fn far_blocks(&self) -> u64 {
        self.reuse.stats.get().far
    }

    /// The kid work of the band hosts (`layout::float::BandWork`).
    #[cfg(test)]
    pub(crate) fn band_work(&self) -> &crate::layout::float::BandWork {
        &self.reuse.band_plans.work
    }

    /// Far records kept for the next build.
    #[cfg(test)]
    pub(crate) fn far_records(&self) -> usize {
        self.reuse.far_records()
    }
}
