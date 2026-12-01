//! The rebuild ledger of the journal: what the engine did again for a frame
//! and why — per node the kind of work (style, layout, element build,
//! repaint in place), the source of its mark (`state:hover`, `attr`, …), the
//! changed property group, the number of nodes it covers and the engine line
//! that decided it (Chrome's style/layout invalidation tracking events carry
//! the node, reason and stack, `inspector_trace_events.cc`; Firefox's
//! `Styles` marker the element counts). Also the document's `request_layout`
//! calls of a draw with their initiator.
//!
//! Exact node counts by kind, a bounded list of records (`KEPT`, then `more`)
//! and the main reason (the group with the most nodes). Off while the
//! journal is off: each record point is one relaxed load.
//! Not taken with the rest of the journal between frames: the work an
//! input caused before a frame belongs to that frame (`take_rebuilds`).

use super::{Shared, enabled, kept_here};
use std::collections::BTreeMap;
use std::panic::Location;

/// Records kept between two takes; later ones are only counted.
const KEPT: usize = 64;

mod marks;
pub use marks::{LayoutCall, Source, draw_request, layout_call, layout_input, source};

/// The kinds of work, in the order of `Rebuilds::nodes`.
pub const WORKS: [&str; 4] = ["style", "layout", "build", "paint"];

/// What was done again for a node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Work {
    /// Its style was computed again.
    Style,
    /// Its block is laid out again (its records were dropped).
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

/// One decision to do work again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rebuild {
    pub work: Work,
    /// The box node id (0: the document, or a node without a box).
    pub node: u64,
    /// Nodes the work covers.
    pub nodes: u64,
    /// What marked it: `state:<pseudo-class>`, `attr`, `text`, `markup`, `frame`.
    pub source: &'static str,
    /// The class of the change: a style group or a structural cause.
    pub reason: &'static str,
    pub detail: String,
    pub site: &'static Location<'static>,
}

/// What the ledger holds since the last take.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rebuilds {
    pub entries: Vec<Rebuild>,
    /// Records past the bound, counted only.
    pub more: u64,
    /// Nodes by kind of work (`WORKS`).
    pub nodes: [u64; 4],
    /// Records by kind of work.
    pub records: [u64; 4],
    /// Nodes by (work, source, reason).
    pub groups: BTreeMap<(Work, &'static str, &'static str), u64>,
    pub layout_calls: Vec<LayoutCall>,
    pub layout_calls_more: u64,
}

impl Rebuilds {
    const fn new() -> Self {
        Self {
            entries: Vec::new(),
            more: 0,
            nodes: [0; 4],
            records: [0; 4],
            groups: BTreeMap::new(),
            layout_calls: Vec::new(),
            layout_calls_more: 0,
        }
    }

    /// The group with the most nodes: the frame's main reason.
    pub fn top(&self) -> Option<((Work, &'static str, &'static str), u64)> {
        (self.groups.iter())
            .max_by_key(|&(key, n)| (*n, std::cmp::Reverse(*key)))
            .map(|(k, n)| (*k, *n))
    }

    pub fn is_empty(&self) -> bool {
        self.records == [0; 4] && self.layout_calls.is_empty() && self.layout_calls_more == 0
    }
}

/// The last window frame that did work, for a live panel.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Summary {
    /// The window frame's number among those journaled.
    pub frame: u64,
    pub nodes: [u64; 4],
    pub top: Option<((Work, &'static str, &'static str), u64)>,
    pub layout_calls: u32,
    /// When the frame was painted (a session recording matches it to inputs).
    pub at: Option<std::time::Instant>,
}

/// Frame summaries kept for a recorder between two `take_frame_summaries`.
const RECENT: usize = 512;

struct Ledger {
    taken: Rebuilds,
    /// The same counts for the current window frame (`roll`).
    frame: Rebuilds,
    /// `request_layout` calls of the current window frame.
    frame_calls: u32,
    last: Option<Summary>,
    /// The frames that did work since the last take (`RECENT`), and those past it.
    recent: (Vec<Summary>, u64),
    frames: u64,
    /// The mark being applied (`Source`).
    source: &'static str,
    /// The last layout input that changed in this draw.
    input: Option<String>,
    /// The input that asked for the next draw (`draw_request`).
    request: Option<String>,
}

static LEDGER: Shared<Ledger> = Shared::new(Ledger {
    taken: Rebuilds::new(),
    frame: Rebuilds::new(),
    frame_calls: 0,
    last: None,
    recent: (Vec::new(), 0),
    frames: 0,
    source: "frame",
    input: None,
    request: None,
});

fn add(to: &mut Rebuilds, r: &Rebuild) {
    let i = r.work as usize;
    to.nodes[i] += r.nodes;
    to.records[i] += 1;
    *to.groups.entry((r.work, r.source, r.reason)).or_default() += r.nodes;
}

/// Record that `nodes` nodes at `node` get `work` for `reason` (detail computed only while recording).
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
        let site = Location::caller();
        let mut l = LEDGER.lock();
        let record = Rebuild {
            work,
            node,
            nodes,
            source: l.source,
            reason,
            detail: String::new(),
            site,
        };
        add(&mut l.frame, &record);
        add(&mut l.taken, &record);
        if l.taken.entries.len() < KEPT {
            drop(l);
            let record = Rebuild {
                detail: detail(),
                ..record
            };
            let mut l = LEDGER.lock();
            match l.taken.entries.len() < KEPT {
                true => l.taken.entries.push(record),
                false => l.taken.more += 1,
            }
        } else {
            l.taken.more += 1;
        }
    }
}

/// A document frame was painted in a window: the frame's counts become the
/// panel's summary when it did work.
pub(super) fn roll() {
    let mut l = LEDGER.lock();
    l.frames += 1;
    let frame = std::mem::replace(&mut l.frame, Rebuilds::new());
    let calls = std::mem::take(&mut l.frame_calls);
    // A replayed frame (no record, one call or none) keeps the last summary.
    if frame.records != [0; 4] || calls > 1 {
        let summary = Summary {
            frame: l.frames,
            nodes: frame.nodes,
            top: frame.top(),
            layout_calls: calls,
            at: Some(std::time::Instant::now()),
        };
        match l.recent.0.len() < RECENT {
            true => l.recent.0.push(summary.clone()),
            false => l.recent.1 += 1,
        }
        l.last = Some(summary);
    }
}

/// The frames that did work since the last take, and how many were past the bound.
pub fn take_frame_summaries() -> (Vec<Summary>, u64) {
    std::mem::take(&mut LEDGER.lock().recent)
}

/// The ledger since the last take.
pub fn take_rebuilds() -> Rebuilds {
    std::mem::replace(&mut LEDGER.lock().taken, Rebuilds::new())
}

/// The last window frame that did work, without taking anything.
pub fn last_rebuild() -> Option<Summary> {
    LEDGER.lock().last.clone()
}

/// The last reader left: nothing stays for the next.
pub(super) fn clear() {
    let mut l = LEDGER.lock();
    l.taken = Rebuilds::new();
    l.frame = Rebuilds::new();
    l.frame_calls = 0;
    l.recent = (Vec::new(), 0);
    l.input = None;
    l.request = None;
}

#[cfg(test)]
mod tests;
