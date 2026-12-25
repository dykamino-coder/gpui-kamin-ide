//! Frame geometry by node, on request (`request_geometry`): sticky boxes
//! with their containing block, scrollport and shift, scrollers with their
//! offsets. Recorded only while the journal is on and a reader asked for
//! geometry. Each row names its draw; at most `KEPT` rows of one draw, then
//! counted, except the root scroller's, which every draw keeps.

use super::{Shared, enabled, kept_here};
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};

const KEPT: usize = 64;

static REQUESTS: AtomicUsize = AtomicUsize::new(0);
/// Rows, rows past the bound, and the draw and row count the bound reads.
static ROWS: Shared<(Vec<Row>, u64, u64, usize)> = Shared::new((Vec::new(), 0, 0, 0));

/// A rectangle as `[x, y, width, height]` in window pixels.
pub type Rect = [f32; 4];

/// One node's geometry in a frame.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Row {
    /// The draw it belongs to (`Draw::draw`); set when recorded.
    pub draw: u64,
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
        let mut row = row();
        row.draw = super::rebuild::current_draw();
        let mut rows = ROWS.lock();
        if rows.2 != row.draw {
            (rows.2, rows.3) = (row.draw, 0);
        }
        // A node seen again in the same draw (prepaint, then its replay)
        // keeps its last row: one row per node and kind in a draw.
        let same = |r: &Row| r.draw == row.draw && r.node == row.node && r.kind == row.kind;
        let mut draw = rows.0.iter().rev().take_while(|r| r.draw == row.draw);
        if let Some(back) = draw.position(same) {
            let at = rows.0.len() - 1 - back;
            rows.0[at] = row;
        } else if row.kind == "root_scroll" || rows.3 < KEPT {
            rows.3 += usize::from(row.kind != "root_scroll");
            rows.0.push(row);
        } else {
            rows.1 += 1;
        }
    }
}

/// Rows since the last take and how many were past the bound.
pub fn take_geometry() -> (Vec<Row>, u64) {
    let mut rows = ROWS.lock();
    (std::mem::take(&mut rows.0), std::mem::take(&mut rows.1))
}
