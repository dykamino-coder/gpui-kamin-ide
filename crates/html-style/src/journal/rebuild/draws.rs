//! Draws of the rebuild ledger: the work of the open draw, its close when a
//! document frame is painted (built or replayed), the `unattributed` record
//! of a built draw nobody explained, and records held until a plan holds.

use super::{Counts, KEPT, LEDGER, Rebuild, Work, enabled, flush, kept_here};
use std::panic::Location;
use std::thread::ThreadId;
use std::time::{Duration, Instant};

/// Draws kept between two takes; later ones are only counted.
const DRAWS: usize = 16;
/// Draws kept for a recorder between two takes (every draw, replays too:
/// a recorder ties each presented frame to its draws).
const RECENT: usize = 512;

/// The work of the draw being made.
pub(in crate::journal) struct Open {
    pub(super) counts: Counts,
    /// `request_layout` calls of the document in this draw.
    pub(super) calls: u32,
    /// The engine's reason to build instead of replaying (`frame_miss`).
    miss: Option<&'static str>,
}

impl Open {
    pub(super) const fn new() -> Self {
        Self {
            counts: Counts::new(),
            calls: 0,
            miss: None,
        }
    }
}

/// One closed draw: what it did and whether its frame was built.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Draw {
    /// The draw's number among those journaled (`Rebuild::draw`).
    pub draw: u64,
    /// The frame was built (`false`: replayed).
    pub built: bool,
    pub nodes: [u64; 4],
    pub records: [u64; 4],
    /// The group with the most nodes (`Counts::top`).
    pub top: Option<((Work, &'static str, &'static str), u64)>,
    /// The group that names the reason (`Counts::cause`).
    pub cause: Option<((Work, &'static str, &'static str), u64)>,
    pub layout_calls: u32,
    /// Why the frame was built instead of replayed (`frame_miss.*`).
    pub miss: Option<&'static str>,
    /// When it closed, inside the window draw that painted it.
    pub at: Option<Instant>,
    /// Wall time of the document root by phase until the close
    /// (`ROOT_PHASES`; work before the draw for it, such as a layout outside
    /// the draw, included); `None` when the root was not observed.
    pub phases: Option<[Duration; 6]>,
    /// When the root's attempt began: `phases` lie in `[phases_from, at]`.
    /// gpui runs `update_rendering` (the document's layout outside the draw)
    /// before the window draw begins, so this precedes the window draw.
    pub phases_from: Option<Instant>,
}

/// A root attempt's start and its wall time by phase (`Draw::phases`).
pub type RootPhases = (Instant, [Duration; 6]);

/// What one recording thread holds in the ledger: the source of its marks,
/// the records of its plan not yet known to hold, the mark of its last
/// `request_layout` call in gpui's frame events.
pub(in crate::journal) struct Here {
    id: ThreadId,
    pub(super) source: &'static str,
    pending: Option<Vec<Rebuild>>,
    pub(super) called_at: u64,
}

/// The entry of the calling thread (made on its first record).
pub(super) fn here(threads: &mut Vec<Here>) -> &mut Here {
    let id = std::thread::current().id();
    let at = match threads.iter().position(|h| h.id == id) {
        Some(at) => at,
        None => {
            threads.push(Here {
                id,
                source: "frame",
                pending: None,
                called_at: 0,
            });
            threads.len() - 1
        }
    };
    &mut threads[at]
}

/// Add `r` to the open draw, or to the plan pending on this thread.
pub(super) fn push(mut r: Rebuild, detail: impl FnOnce() -> String) {
    let mut l = LEDGER.lock();
    let h = here(&mut l.threads);
    r.source = h.source;
    if let Some(p) = h.pending.as_mut() {
        if p.len() < KEPT {
            r.detail = detail();
        }
        p.push(r);
        return;
    }
    r.draw = l.draw;
    l.open.counts.add(&r);
    l.taken.counts.add(&r);
    match l.taken.entries.len() < KEPT {
        true => {
            r.detail = detail();
            l.taken.entries.push(r);
        }
        false => l.taken.more += 1,
    }
}

/// Records made on this thread while a plan is decided: kept by `commit`,
/// dropped with the guard when the plan is refused.
#[must_use = "records are held only while the guard lives"]
pub struct Pending(bool);

impl Pending {
    pub fn start() -> Self {
        if !(enabled() && kept_here()) {
            return Self(false);
        }
        // An inner plan's records stay with the outer one.
        let mut l = LEDGER.lock();
        let h = here(&mut l.threads);
        Self(h.pending.is_none() && h.pending.replace(Vec::new()).is_none())
    }

    /// The plan holds: its records join the open draw.
    pub fn commit(mut self) {
        if std::mem::take(&mut self.0) {
            let mut l = LEDGER.lock();
            if let Some(records) = here(&mut l.threads).pending.take() {
                flush(&mut l, records);
            }
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if self.0 {
            here(&mut LEDGER.lock().threads).pending = None;
        }
    }
}

/// The engine refused to replay the frame record: `code` (`frame_miss.*`).
pub fn frame_miss(code: &'static str) {
    if enabled() && kept_here() {
        LEDGER.lock().open.miss.get_or_insert(code);
    }
}

/// A document frame was painted (`built`, or replayed): the draw closes
/// with the root's `phases` so far.
#[track_caller]
pub(in crate::journal) fn roll(built: bool, phases: Option<RootPhases>) {
    let site = Location::caller();
    let mut l = LEDGER.lock();
    let draw = l.draw;
    let records = l.open.counts.records;
    if built && records[..3] == [0; 3] {
        let r = Rebuild {
            work: Work::Build,
            draw,
            node: 0,
            nodes: 0,
            source: l.open.miss.unwrap_or("frame"),
            reason: "unattributed",
            detail: "the frame was built with no recorded style, layout or build work".into(),
            site,
        };
        l.open.counts.add(&r);
        l.taken.counts.add(&r);
        match l.taken.entries.len() < KEPT {
            true => l.taken.entries.push(r),
            false => l.taken.more += 1,
        }
    }
    let open = std::mem::replace(&mut l.open, Open::new());
    let summary = Draw {
        draw,
        built,
        nodes: open.counts.nodes,
        records: open.counts.records,
        top: open.counts.top(),
        cause: open.counts.cause(),
        layout_calls: open.calls,
        miss: open.miss,
        at: Some(Instant::now()),
        phases: phases.map(|p| p.1),
        phases_from: phases.map(|p| p.0),
    };
    l.draw += 1;
    // A draw that kept one draw request: the next draw has none of its own.
    l.request = None;
    match l.taken.draws.len() < DRAWS {
        true => l.taken.draws.push(summary.clone()),
        false => l.taken.draws_more += 1,
    }
    match l.recent.0.len() < RECENT {
        true => l.recent.0.push(summary.clone()),
        false => l.recent.1 += 1,
    }
    if summary.records != [0; 4] {
        l.last = Some(summary);
    }
}

/// The wall-clock phases of a document root in a draw, in the order of
/// `Draw::phases` (exclusive: each instant is charged to one phase).
pub const ROOT_PHASES: [&str; 6] = [
    "build",
    "request_layout",
    "layout_as_root",
    "host_layout_between_request_and_prepaint",
    "prepaint",
    "paint",
];

/// The draw that work done now belongs to (`Rebuild::draw`): an input
/// handled before a draw joins the next draw, as a frame index ties an event
/// to the frame that presents it. 0 while the journal is off.
pub fn open_draw() -> u64 {
    if enabled() { LEDGER.lock().draw } else { 0 }
}

/// The draws closed since the last take, and how many were past the bound.
pub fn take_frame_summaries() -> (Vec<Draw>, u64) {
    std::mem::take(&mut LEDGER.lock().recent)
}
