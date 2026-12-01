//! Draws of the rebuild ledger: the work of the open draw, its close when a
//! document frame is painted (built or replayed), the `unattributed` record
//! of a built draw nobody explained, and records held until a plan holds.

use super::{Counts, KEPT, LEDGER, Rebuild, Work, enabled, flush, kept_here};
use std::cell::RefCell;
use std::panic::Location;
use std::time::Instant;

/// Draws kept between two takes; later ones are only counted.
const DRAWS: usize = 16;
/// Draws that did work kept for a recorder between two takes.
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
    pub top: Option<((Work, &'static str, &'static str), u64)>,
    pub layout_calls: u32,
    /// Why the frame was built instead of replayed (`frame_miss.*`).
    pub miss: Option<&'static str>,
    /// When it was painted (a session recording matches it to inputs).
    pub at: Option<Instant>,
}

thread_local! {
    /// Records of a plan not yet known to hold (`Pending`).
    static PENDING: RefCell<Option<Vec<Rebuild>>> = const { RefCell::new(None) };
}

/// Add `r` to the open draw, or to the plan pending on this thread.
pub(super) fn push(r: Rebuild, detail: impl FnOnce() -> String) {
    let free = PENDING.with_borrow_mut(|p| match p {
        Some(p) => {
            let mut r = r;
            if p.len() < KEPT {
                r.detail = detail();
            }
            p.push(r);
            None
        }
        None => Some((r, detail)),
    });
    let Some((mut r, detail)) = free else {
        return;
    };
    let mut l = LEDGER.lock();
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
        Self(PENDING.with_borrow_mut(|p| p.is_none() && p.replace(Vec::new()).is_none()))
    }

    /// The plan holds: its records join the open draw.
    pub fn commit(mut self) {
        if std::mem::take(&mut self.0)
            && let Some(records) = PENDING.with_borrow_mut(Option::take)
        {
            flush(records);
        }
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if self.0 {
            PENDING.with_borrow_mut(Option::take);
        }
    }
}

/// The engine refused to replay the frame record: `code` (`frame_miss.*`).
pub fn frame_miss(code: &'static str) {
    if enabled() && kept_here() {
        LEDGER.lock().open.miss.get_or_insert(code);
    }
}

/// A document frame was painted (`built`, or replayed): the draw closes.
#[track_caller]
pub(in crate::journal) fn roll(built: bool) {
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
        layout_calls: open.calls,
        miss: open.miss,
        at: Some(Instant::now()),
    };
    l.draw += 1;
    // A draw that kept one draw request: the next draw has none of its own.
    l.request = None;
    match l.taken.draws.len() < DRAWS {
        true => l.taken.draws.push(summary.clone()),
        false => l.taken.draws_more += 1,
    }
    if summary.records != [0; 4] {
        match l.recent.0.len() < RECENT {
            true => l.recent.0.push(summary.clone()),
            false => l.recent.1 += 1,
        }
        l.last = Some(summary);
    }
}

/// The draws that did work since the last take, and how many were past the bound.
pub fn take_frame_summaries() -> (Vec<Draw>, u64) {
    std::mem::take(&mut LEDGER.lock().recent)
}
