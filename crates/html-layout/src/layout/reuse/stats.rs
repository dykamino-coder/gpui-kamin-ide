//! Counters observing block replay.

/// Counters observing block replay.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
#[test_pub(fields(replay_tracked))]
pub struct ReuseStats {
    /// Blocks wrapped for recording (`recorder::Making`).
    pub tracked: u64,
    pub recorded: u64,
    pub skipped: u64,
    pub rebuilt_frames: u64,
    /// Blocks of the root flow replayed on screen without a build: skipped
    /// blocks whose output of the last frame was replayed, and blocks whose
    /// layout subtree was claimed whole (`replay`).
    pub replayed: u64,
    /// Of `replayed`, blocks whose layout subtree was claimed whole.
    pub subtrees: u64,
    /// Blocks wrapped for a subtree replay record (`replay::PendingReplay`).
    #[cfg(feature = "engine-test-support")]
    pub(crate) replay_tracked: u64,
    /// Far blocks laid out from their kept layout subtree without a build
    /// (`far`).
    pub far: u64,
    /// Elements of box contents replayed at any depth (`content`), apart
    /// from the root flow's blocks.
    pub contents: u64,
    /// Blocks of the root flow built and not wrapped for recording, by the
    /// first condition they failed (`REFUSALS`, `FlowCx::record_built`).
    pub refused: [u64; REFUSALS.len()],
    /// Element children of a claimed flow built rather than stood in by a
    /// record, by the first condition the stand-in failed (`BUILT`,
    /// `FlowCx::placeholder`); a repeated build of a refused frame counts
    /// under `built_again` alone.
    pub built: [u64; BUILT.len()],
    /// Blocks wrapped for recording whose record was not sealed after the
    /// frame's paint, by the first condition it failed (`UNSEALED`,
    /// `Pending::seal`).
    pub unsealed: [u64; UNSEALED.len()],
    /// Stand-ins refused before prepaint (`FlowReuse::validate`): on the
    /// screen interest without a replay, and far records no longer far.
    pub stand_ins_refused: [u64; 2],
}

impl ReuseStats {
    /// Stand-ins refused by `FlowReuse::validate`: `screen` on the screen
    /// interest without a replay, `far` far records no longer far.
    pub(super) fn refused_stand_ins(&mut self, screen: usize, far: usize) {
        self.stand_ins_refused[0] += screen as u64;
        self.stand_ins_refused[1] += far as u64;
    }
}

impl super::Store {
    /// Change the block reuse counters.
    pub(super) fn count(&self, f: impl FnOnce(&mut ReuseStats)) {
        let mut s = self.stats.get();
        f(&mut s);
        self.stats.set(s);
    }
}

impl super::FlowReuse {
    /// Кадр собран заново без заместителей (`validate`).
    pub fn note_rebuild(&self) {
        self.store.count(|s| s.rebuilt_frames += 1);
    }
}

/// Names of the reasons counted in `ReuseStats::built`.
pub const BUILT: [&str; 10] = [
    // A repeated build of a frame whose stand-ins were refused (`again`).
    "built_again",
    // The flow records nothing, the build allows no stand-in, or an
    // anonymous box.
    "built_off",
    "built_edge",
    "built_floats",
    // Refused on the screen by this key (`Store::refused`).
    "built_refused",
    // No record, and none was attempted by the last wrap of it.
    "built_no_record",
    // Its last wrap made no record (`Store::unrecorded`).
    "built_unrecorded",
    // A near record with no current replay, stretched, repainted or banned.
    "built_near",
    "built_key",
    "built_counters",
];

/// Names of the reasons counted in `ReuseStats::unsealed`.
pub const UNSEALED: [&str; 12] = [
    // No ink sink of the frame (the frame did not paint it).
    "unsealed_no_ink",
    // Its prepaint did not run, or ran not inertly (`recorder::wrap`): the
    // range was not quiet, the frame had no translated root environment,
    // asked for frame callbacks, had no layout of it or no leaf snapshot.
    "unsealed_not_prepainted",
    "unsealed_prepaint_not_inert",
    "unsealed_not_translated",
    "unsealed_frame_callbacks",
    "unsealed_no_layout",
    "unsealed_no_snapshot",
    // Not painted, or tainted ink.
    "unsealed_not_painted",
    "unsealed_tainted",
    // Near the screen interest and no replayable output.
    "unsealed_near_no_replay",
    // Recorded at another width without a range of widths.
    "unsealed_width",
    // No origin or leaf snapshot.
    "unsealed_no_leaf",
];

/// The index of `name` in `names`.
pub(crate) const fn index_of(names: &[&str], name: &str) -> usize {
    let mut i = 0;
    while i < names.len() {
        if const_eq(names[i].as_bytes(), name.as_bytes()) {
            return i;
        }
        i += 1;
    }
    panic!("unknown name");
}

/// Names of the refusals counted in `ReuseStats::refused`.
pub const REFUSALS: [&str; 14] = [
    // A block built before it in the flow put a float outside its box.
    "refused_floats",
    // An anonymous box (no element of its own).
    "refused_anonymous",
    // Its build made other than one element, or handed outlines,
    // coordinates, late or queued positioned boxes outside it, or its
    // element carries paint metadata.
    "refused_not_single",
    "refused_outlines",
    "refused_coordinates",
    "refused_late_positioned",
    "refused_queued_positioned",
    "refused_paint_metadata",
    // Built in a run of restyles: recorded for replay only.
    "refused_restyled",
    // The flow's key differs from the last build's (first build too).
    "refused_unsettled",
    // First or last child of a flow whose edges are read.
    "refused_edge",
    // Its subtree has an element that is not inert (`plain::reason::skip_check`).
    "refused_subtree_not_flow",
    "refused_subtree_layered",
    // The recorder declined it (`FlowCx::record_skip`).
    "refused_skip_declined",
];

/// The index of refusal `name` in `REFUSALS`.
pub(crate) const fn refusal(name: &str) -> usize {
    index_of(&REFUSALS, name)
}

const fn const_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        if a[i] != b[i] {
            return false;
        }
        i += 1;
    }
    true
}
