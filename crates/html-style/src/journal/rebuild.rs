//! The rebuild ledger of the journal: what the engine did again and why, by
//! draw. Each record names the kind of work (style, layout, element build,
//! repaint in place), the draw it belongs to, the node, the number of nodes
//! it covers, the source of its mark (`state:hover`, `attr`, …), the changed
//! property group or structural cause and the engine line that did it
//! (Chrome's style/layout invalidation tracking carries the node, reason and
//! stack, `inspector_trace_events.cc`; Firefox's `Styles` marker the counts).
//!
//! Work before a draw belongs to the next draw. A draw that built its frame
//! with no record of style, layout or build work gets an `unattributed`
//! record with the reason the engine refused a replay (`frame_miss`), so a
//! new path of rebuilding cannot stay silent. Records of a plan are kept
//! only once the plan holds (`Pending`). Exact counts by kind, a bounded
//! list of records (`KEPT`, then `more`), a summary per draw (`Draw`). Off
//! while the journal is off: each record point is one relaxed load.

use super::{Shared, enabled, kept_here};
use std::collections::BTreeMap;
use std::panic::Location;

/// Records kept between two takes; later ones are only counted.
const KEPT: usize = 64;

mod draws;
mod marks;
pub(super) use draws::roll;
pub use draws::{
    Draw, Pending, ROOT_PHASES, RootPhases, frame_miss, open_draw, take_frame_summaries,
};
pub use marks::{LayoutCall, Source, draw_request, layout_call, source};

/// The kinds of work, in the order of `Rebuilds::nodes`.
pub const WORKS: [&str; 4] = ["style", "layout", "build", "paint"];
/// What was done again for a node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Work {
    /// Its style was computed again (elements whose style a restyle probed,
    /// or every element of a document built anew).
    Style,
    /// Its block is laid out again (its layout records were dropped).
    Layout,
    /// Its elements and boxes are built again.
    Build,
    /// Its paint values are written in place, nothing laid out.
    Paint,
}

impl Work {
    pub fn name(self) -> &'static str {
        WORKS[self as usize]
    }
}

/// One piece of work done again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rebuild {
    pub work: Work,
    /// The draw it belongs to (`Draw::draw`).
    pub draw: u64,
    /// The box node id (0: the document, or a node without a box).
    pub node: u64,
    /// Nodes the work covers.
    pub nodes: u64,
    /// What marked it: `state:<pseudo-class>`, `attr`, `text`, `markup`,
    /// `media`, `frame`, or the `frame_miss.*` code of an unattributed build.
    pub source: &'static str,
    /// The class of the change: a style group or a structural cause.
    pub reason: &'static str,
    pub detail: String,
    pub site: &'static Location<'static>,
}

/// Counts of one span of work: nodes and records by kind, nodes by group.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Counts {
    pub nodes: [u64; 4],
    pub records: [u64; 4],
    /// Nodes by (work, source, reason).
    pub groups: BTreeMap<(Work, &'static str, &'static str), u64>,
}

impl Counts {
    const fn new() -> Self {
        Self {
            nodes: [0; 4],
            records: [0; 4],
            groups: BTreeMap::new(),
        }
    }

    fn add(&mut self, r: &Rebuild) {
        let i = r.work as usize;
        self.nodes[i] += r.nodes;
        self.records[i] += 1;
        *self.groups.entry((r.work, r.source, r.reason)).or_default() += r.nodes;
    }

    /// The group with the most nodes (ties: the smallest key).
    pub fn top(&self) -> Option<((Work, &'static str, &'static str), u64)> {
        (self.groups.iter())
            .max_by_key(|&(key, n)| (*n, std::cmp::Reverse(*key)))
            .map(|(k, n)| (*k, *n))
    }

    /// The cause: the group with the most nodes other than the style probe
    /// (`Style` `restyle`: every element whose style was computed again,
    /// which counts work but names no reason), the probe only when nothing
    /// else was recorded. The block records a restyle dropped (`Layout`
    /// `restyle`) are blocks laid out again and stay candidates.
    pub fn cause(&self) -> Option<((Work, &'static str, &'static str), u64)> {
        let probe = |key: &(Work, &str, &str)| key.0 == Work::Style && key.2 == "restyle";
        (self.groups.iter())
            .max_by_key(|&(key, n)| (!probe(key), *n, std::cmp::Reverse(*key)))
            .map(|(k, n)| (*k, *n))
    }
}

/// What the ledger holds since the last take.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rebuilds {
    pub entries: Vec<Rebuild>,
    /// Records past the bound, counted only.
    pub more: u64,
    pub counts: Counts,
    /// The draws closed since the last take (`draws::DRAWS`, then counted).
    pub draws: Vec<Draw>,
    pub draws_more: u64,
    pub layout_calls: Vec<LayoutCall>,
    pub layout_calls_more: u64,
}

impl Rebuilds {
    const fn new() -> Self {
        Self {
            entries: Vec::new(),
            more: 0,
            counts: Counts::new(),
            draws: Vec::new(),
            draws_more: 0,
            layout_calls: Vec::new(),
            layout_calls_more: 0,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.counts.records == [0; 4] && self.draws.is_empty() && self.layout_calls.is_empty()
    }
}

struct Ledger {
    taken: Rebuilds,
    /// The draw being made: its number and work so far.
    draw: u64,
    open: draws::Open,
    last: Option<Draw>,
    /// The draws that did work, for a recorder (`take_frame_summaries`).
    recent: (Vec<Draw>, u64),
    /// The input that asked for the next draw (`draw_request`).
    request: Option<String>,
    /// Each recording thread's source, pending plan and call mark.
    threads: Vec<draws::Here>,
}

static LEDGER: Shared<Ledger> = Shared::new(Ledger {
    taken: Rebuilds::new(),
    draw: 1,
    open: draws::Open::new(),
    last: None,
    recent: (Vec::new(), 0),
    request: None,
    threads: Vec::new(),
});

/// Record that `nodes` nodes at `node` get `work` for `reason` (detail
/// computed only while recording, for kept records).
#[track_caller]
#[inline]
pub fn rebuild(
    work: Work,
    node: u64,
    nodes: u64,
    reason: &'static str,
    detail: impl FnOnce() -> String,
) {
    if enabled() && kept_here() {
        let record = Rebuild {
            work,
            draw: 0,
            node,
            nodes,
            // The thread's source, set under the ledger's lock (`draws::push`).
            source: "frame",
            reason,
            detail: String::new(),
            site: Location::caller(),
        };
        draws::push(record, detail);
    }
}

/// Add `records` (sorted by work and node, so the kept ones do not depend
/// on hash order) to the open draw.
fn flush(l: &mut Ledger, mut records: Vec<Rebuild>) {
    records.sort_by_key(|r| (r.work, r.node));
    for mut r in records {
        r.draw = l.draw;
        l.open.counts.add(&r);
        l.taken.counts.add(&r);
        match l.taken.entries.len() < KEPT {
            true => l.taken.entries.push(r),
            false => l.taken.more += 1,
        }
    }
}

/// The ledger since the last take.
pub fn take_rebuilds() -> Rebuilds {
    std::mem::replace(&mut LEDGER.lock().taken, Rebuilds::new())
}

/// The number of the draw being made.
pub(super) fn current_draw() -> u64 {
    LEDGER.lock().draw
}
/// The last draw that did work, without taking anything.
pub fn last_rebuild() -> Option<Draw> {
    LEDGER.lock().last.clone()
}

/// The last reader left: nothing stays for the next.
pub(super) fn clear() {
    let mut l = LEDGER.lock();
    l.taken = Rebuilds::new();
    l.open = draws::Open::new();
    l.last = None;
    l.recent = (Vec::new(), 0);
    l.request = None;
    l.threads.clear();
}

#[cfg(test)]
mod tests;
