//! KaminIDE patch: hit entries — where the boxes a host painted lie, kept
//! with the scene that drew them, so the element under a point is found by a
//! query on demand (`Window::element_at`) instead of a hitbox per box that
//! every frame inserts and copies again.
//!
//! A box records one entry when it paints (`Window::record_hit`): its owner
//! (the host's node key), its border box on the screen, the paint command it
//! precedes and, for the few that need it, a side record (inverse matrix,
//! radii, clip chain, inline refinement). Entries painted in a row form an
//! immutable leaf; a scene that copies commands from another (a replayed,
//! moved, placed or scrolled record, a group, a plane) copies no entry: it
//! appends a chunk naming the source's leaf or whole list with the copy's
//! placement (`chunks`), so a frame that replays a document copies no entry
//! and a leaf's index, built at the first query, serves every later frame.
//! WebRender keeps hit items with its display list (`hit_test.rs`), Blink
//! walks its fragment tree (`box_fragment_painter.cc` `NodeAtPoint`); with
//! no fragment tree kept between frames, the paint is the geometry here.

mod chunks;
pub(crate) mod index;
mod query;
mod shape;
#[cfg(test)]
mod tests;

pub(crate) use chunks::{ChunkSource, Depth, Edge, HitList, Place, SceneHits};
pub use query::HitTarget;
pub(crate) use query::{FrameNodes, Path, element_at, trace_at};
pub use shape::HitClip;
pub(crate) use shape::{Affine, ClipShape, PlaneMap, cursor_bits, cursor_of, in_rounded};

use super::{Bounds, ScaledPixels};
use crate::{Corners, CursorStyle, Pixels, Point, ScrollNodeId};
use std::cell::OnceCell;
use std::rc::Rc;

/// Counters of hit-entry work on this thread (a window paints on one
/// thread; read by benches and tests, which run in parallel).
pub mod hit_counters {
    use std::cell::Cell;
    use std::thread::LocalKey;
    thread_local! {
        /// Entries recorded by fresh paint.
        pub static WRITTEN: Cell<u64> = const { Cell::new(0) };
        /// Entries written again by a copy of commands: zero by design.
        pub static COPIED: Cell<u64> = const { Cell::new(0) };
        /// Chunks appended by copies of commands (a few words each).
        pub static CHUNKS: Cell<u64> = const { Cell::new(0) };
        /// Leaf indices built.
        pub static INDEX_BUILDS: Cell<u64> = const { Cell::new(0) };
        /// Bytes of the leaf indices built.
        pub static INDEX_BYTES: Cell<u64> = const { Cell::new(0) };
        /// Queries.
        pub static QUERIES: Cell<u64> = const { Cell::new(0) };
        /// Total query time, nanoseconds.
        pub static QUERY_NS: Cell<u64> = const { Cell::new(0) };
        /// Entries the queries tested exactly.
        pub static CANDIDATES: Cell<u64> = const { Cell::new(0) };
    }

    /// Add `n` to `counter`.
    pub(crate) fn add(counter: &'static LocalKey<Cell<u64>>, n: u64) {
        counter.with(|c| c.set(c.get() + n));
    }

    fn get(counter: &'static LocalKey<Cell<u64>>) -> u64 {
        counter.with(Cell::get)
    }

    /// The counters at one moment.
    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    #[expect(missing_docs)]
    pub struct Snapshot {
        pub written: u64,
        pub copied: u64,
        pub chunks: u64,
        pub index_builds: u64,
        pub index_bytes: u64,
        pub queries: u64,
        pub query_ns: u64,
        pub candidates: u64,
    }

    /// Read every counter.
    pub fn snapshot() -> Snapshot {
        Snapshot {
            written: get(&WRITTEN),
            copied: get(&COPIED),
            chunks: get(&CHUNKS),
            index_builds: get(&INDEX_BUILDS),
            index_bytes: get(&INDEX_BYTES),
            queries: get(&QUERIES),
            query_ns: get(&QUERY_NS),
            candidates: get(&CANDIDATES),
        }
    }
}

/// The inline boxes of a paragraph for the query (`HitSide::inline`).
pub trait InlineHit {
    /// The innermost inline box whose fragment holds `local` (the point in
    /// the coordinates the paragraph painted in, window pixels) and its
    /// cursor; `None` over no fragment.
    fn target_at(&self, local: Point<Pixels>) -> Option<(u64, Option<CursorStyle>)>;
}

/// One painted box: 32 bytes.
#[derive(Clone, Copy, Debug)]
pub(crate) struct HitEntry {
    pub(crate) owner: u64,
    /// The border box placed on the screen (its transformed bounds) within
    /// the box's own mask, device pixels, at the recorded scroll offsets.
    pub(crate) rect: Bounds<ScaledPixels>,
    /// The paint command the box precedes in the scene it painted in.
    pub(crate) at: u32,
    pub(crate) aux: u32,
}

/// `HitEntry::aux`: scroll node index + 1 in the leaf (0: none), the cursor
/// (`shape::cursor_bits`) and three flags.
pub(crate) const NODE_MASK: u32 = 0xFFFF;
/// Painted in the bottom layer (negative z-index, `Scene::push_bottom_layer`).
pub(crate) const BOTTOM: u32 = 1 << 29;
/// The first box of its scene: the root, whose background lies below the
/// bottom layer (`Scene::insert_primitive`).
pub(crate) const ROOT: u32 = 1 << 30;
/// Has a side record.
pub(crate) const SIDE: u32 = 1 << 31;

/// The composition class of an entry in the scene it was painted in: the
/// root, the bottom layer, the rest. A later entry of a lower class lies
/// under an earlier one. Classes order only inside one scene: a query keys
/// an entry by the (class, command) of every scene on its way (`query`).
pub(crate) fn class_of(aux: u32) -> u32 {
    if aux & ROOT != 0 {
        0
    } else if aux & BOTTOM != 0 {
        1
    } else {
        2
    }
}

/// The key component of a command `at` of class `class` (`class_of`).
pub(crate) fn key_of(class: u32, at: u32) -> u64 {
    (class as u64) << 32 | at as u64
}

/// What only a few entries need.
pub(crate) struct HitSide {
    /// The untransformed border box, device pixels.
    pub(crate) local: Bounds<ScaledPixels>,
    /// Screen → `local` coordinates, when the box was painted transformed.
    pub(crate) inverse: Option<Affine>,
    pub(crate) radii: Option<Corners<ScaledPixels>>,
    pub(crate) clip: Option<Rc<HitClip>>,
    /// The inline boxes of a paragraph: the entry hits only over them.
    pub(crate) inline: Option<Rc<dyn InlineHit>>,
}

/// A scroll node an entry was painted under, and the displacement its
/// content had then (the sum of the scroll offsets along its chain).
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct HitNode {
    pub(crate) id: ScrollNodeId,
    pub(crate) at: Point<Pixels>,
}

/// Entries painted in a row into one scene for one key space.
pub(crate) struct HitLeaf {
    pub(crate) entries: Vec<HitEntry>,
    /// Side records by entry index, sorted.
    pub(crate) sides: Vec<(u32, HitSide)>,
    pub(crate) nodes: Vec<HitNode>,
    pub(crate) space: u64,
    pub(crate) scale: f32,
    /// The union of the entries' rectangles (x0, y0, x1, y1): a query that
    /// misses it builds no index.
    pub(crate) bounds: [f32; 4],
    pub(crate) index: OnceCell<index::Index>,
}

impl HitLeaf {
    pub(crate) fn new(space: u64, scale: f32) -> Self {
        let bounds = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
        Self { entries: Vec::new(), sides: Vec::new(), nodes: Vec::new(), space, scale, bounds, index: OnceCell::new() }
    }

    /// Whether the rectangle of some entry may hold `p`.
    pub(crate) fn may_hold(&self, p: Point<ScaledPixels>) -> bool {
        let b = &self.bounds;
        p.x.0 >= b[0] && p.y.0 >= b[1] && p.x.0 < b[2] && p.y.0 < b[3]
    }

    pub(crate) fn side(&self, entry: u32) -> Option<&HitSide> {
        let at = self.sides.binary_search_by_key(&entry, |(i, _)| *i).ok()?;
        Some(&self.sides[at].1)
    }

    /// The node of entry `aux`, if it was painted under one.
    pub(crate) fn node(&self, aux: u32) -> Option<&HitNode> {
        let i = aux & NODE_MASK;
        (i != 0).then(|| &self.nodes[i as usize - 1])
    }

    /// The leaf's index, built at the first query.
    pub(crate) fn index(&self) -> &index::Index {
        self.index.get_or_init(|| index::Index::build(&self.entries))
    }

    /// Bytes the leaf holds, its index included once built.
    pub(crate) fn bytes(&self) -> usize {
        self.entries.capacity() * size_of::<HitEntry>()
            + self.sides.capacity() * size_of::<(u32, HitSide)>()
            + self.nodes.capacity() * size_of::<HitNode>()
            + self.index.get().map_or(0, index::Index::bytes)
    }
}
