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
    let mut i = 0;
    while i < REFUSALS.len() {
        if const_eq(REFUSALS[i].as_bytes(), name.as_bytes()) {
            return i;
        }
        i += 1;
    }
    panic!("unknown refusal");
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
