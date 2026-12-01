//! Frame geometry by node, on request (`request_geometry`): sticky boxes
//! with their containing block, scrollport and shift, scrollers with their
//! offsets. Recorded only while the journal is on and a reader asked for
//! geometry; at most `KEPT` rows between two takes, then counted.

use super::{Shared, enabled, kept_here};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

const KEPT: usize = 64;

static REQUESTS: AtomicUsize = AtomicUsize::new(0);
static ROWS: Shared<(Vec<Row>, u64)> = Shared::new((Vec::new(), 0));

/// A rectangle as `[x, y, width, height]` in window pixels.
pub type Rect = [f32; 4];

/// One node's geometry in a frame.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    pub node: u64,
    /// `sticky`, `scroll` or `root_scroll`.
    pub kind: &'static str,
    /// `prepaint`, `replay` or `paint`.
    pub phase: &'static str,
    pub bounds: Rect,
    /// The containing block a sticky box stays in.
    pub container: Option<Rect>,
    pub scrollport: Option<Rect>,
    pub shift: Option<[f32; 2]>,
    /// The shift without the containing block's limit.
    pub wanted_shift: Option<[f32; 2]>,
    pub offset: Option<[f32; 2]>,
    pub max_offset: Option<[f32; 2]>,
    /// Why a sticky shift is what it is.
    pub reason: &'static str,
}

/// Geometry is recorded while one lives.
#[must_use = "geometry is recorded only while the request lives"]
pub struct Request(());

/// Ask for frame geometry (the journal must be on as well).
pub fn request_geometry() -> Request {
    REQUESTS.fetch_add(1, Relaxed);
    Request(())
}

impl Drop for Request {
    fn drop(&mut self) {
        if REQUESTS.fetch_sub(1, Relaxed) == 1 {
            take_geometry();
        }
    }
}

/// Whether geometry is recorded now.
#[inline]
pub fn geometry_requested() -> bool {
    enabled() && REQUESTS.load(Relaxed) > 0
}

/// Record a row built only while geometry is recorded.
#[inline]
pub fn geometry(row: impl FnOnce() -> Row) {
    if geometry_requested() && kept_here() {
        let row = row();
        let mut rows = ROWS.lock();
        match rows.0.len() < KEPT {
            true => rows.0.push(row),
            false => rows.1 += 1,
        }
    }
}

/// Rows since the last take and how many were past the bound.
pub fn take_geometry() -> (Vec<Row>, u64) {
    std::mem::take(&mut *ROWS.lock())
}
