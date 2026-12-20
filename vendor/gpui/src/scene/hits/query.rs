//! KaminIDE patch: the element under a point, from the hit entries of a
//! frame's scene and of the layers it draws (`Window::element_at`).
//!
//! A chunk is entered only when its clip and its leaf's bounds hold the
//! point mapped through its placement; a leaf's index gives the entries whose
//! rectangle holds it; they are tested exactly (inverse matrix, radii, clip
//! chain, the current clip of their scroll node, inline fragments) in
//! composition order, frontmost first. The frontmost entry of all wins: its
//! key is, for every scene on its way from the frame down, the composition
//! class there (root < bottom layer < the rest, `class_of`) and the command
//! it landed before — the order a frame draws in (Blink hit-tests its
//! layers in paint order too, `paint_layer.cc` `HitTestChildren`).

use super::{ChunkSource, HitLeaf, HitList, HitNode, Place, PlaneMap, SIDE, class_of, cursor_of, hit_counters, in_rounded, key_of};
use crate::{Bounds, CursorStyle, Pixels, Point, ScaledPixels, ScrollNodeId, point, px};
use smallvec::SmallVec;

/// The element a query found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HitTarget {
    /// The host's node key.
    pub key: u64,
    /// The cursor the box asked for, `None` for `auto`.
    pub cursor: Option<CursorStyle>,
    /// The point is over text (an inline refinement answered).
    pub text: bool,
}

/// The scroll nodes of the frame a query reads: each node's displacement
/// now (window pixels) and the real clip of its children (device pixels).
#[derive(Default)]
pub(crate) struct FrameNodes {
    pub(crate) nodes: Vec<(ScrollNodeId, Point<Pixels>, Bounds<ScaledPixels>)>,
    /// KaminIDE patch: each live group's sampled transform this frame, as
    /// the inverse about where its content was painted (`Place::live`); a
    /// group shown untransformed has none.
    pub(crate) live: Vec<(u64, PlaneMap)>,
}

impl FrameNodes {
    fn live(&self, id: u64) -> Option<PlaneMap> {
        self.live.iter().find(|(n, _)| *n == id).map(|&(_, map)| map)
    }

    fn of(&self, id: ScrollNodeId) -> Option<(Point<Pixels>, Bounds<ScaledPixels>)> {
        self.nodes.iter().find(|(n, _, _)| *n == id).map(|&(_, at, clip)| (at, clip))
    }
}

/// The key of an entry: `key_of` for every scene on its way.
pub(crate) type Path = SmallVec<[u64; 6]>;

/// Leaves of at most this many entries are scanned without an index (one
/// index node holds as many).
const SCAN: usize = 16;

struct Search<'a> {
    nodes: &'a FrameNodes,
    space: u64,
    frame_point: Point<ScaledPixels>,
    best: Option<(Path, HitTarget)>,
    scratch: Vec<u32>,
    /// Every candidate tested, with its key and verdict (`trace_at`).
    trace: Option<Vec<String>>,
}

/// `element_at` that lists every candidate it tested (diagnostics).
pub(crate) fn trace_at<'a>(sources: impl IntoIterator<Item = (Path, &'a HitList)>, nodes: &FrameNodes, space: u64, p: Point<ScaledPixels>) -> Vec<String> {
    let mut search = Search { nodes, space, frame_point: p, best: None, scratch: Vec::new(), trace: Some(Vec::new()) };
    for (path, list) in sources {
        search.list(list, &path, p, Place::default(), Point::default(), None);
    }
    search.trace.unwrap_or_default()
}

/// The frontmost entry of key space `space` at `p` (device pixels) over
/// `sources`: each a list and the path of commands it landed at.
pub(crate) fn element_at<'a>(
    sources: impl IntoIterator<Item = (Path, &'a HitList)>,
    nodes: &FrameNodes,
    space: u64,
    p: Point<ScaledPixels>,
) -> Option<HitTarget> {
    let started = std::time::Instant::now();
    let mut search = Search { nodes, space, frame_point: p, best: None, scratch: Vec::new(), trace: None };
    for (path, list) in sources {
        search.list(list, &path, p, Place::default(), Point::default(), None);
    }
    hit_counters::add(&hit_counters::QUERIES, 1);
    hit_counters::add(&hit_counters::QUERY_NS, started.elapsed().as_nanos() as u64);
    search.best.map(|(_, target)| target)
}

impl Search<'_> {
    /// `moved`: how far the copies around `list` moved it (device pixels).
    /// `live`: the inverse of the live group around `list`, which its
    /// leaves apply about where their entries lie now (`leaf`).
    fn list(&mut self, list: &HitList, path: &Path, p: Point<ScaledPixels>, outer: Place, moved: Point<ScaledPixels>, live: Option<PlaneMap>) {
        for chunk in &list.chunks {
            let place = chunk.place;
            // A chunk that moves, projects or animates again inside the live
            // group takes the group's inverse here, before its own place.
            let (p, live) = match live {
                Some(map) if place.offset != Point::default() || place.projection.is_some() || place.live.is_some() => {
                    let Some(q) = map.apply(p) else { continue };
                    (q, None)
                }
                live => (p, live),
            };
            if place.clip.is_some_and(|clip| !clip.contains(&p)) {
                continue;
            }
            let back = p - place.offset;
            let Some(inner) = (match place.projection {
                Some(map) => map.apply(back),
                None => Some(back),
            }) else {
                continue;
            };
            let here = Place { node: place.node.or(outer.node), bottom: place.bottom || outer.bottom, ..Place::default() };
            // A leaf painted here orders by its entries' own commands; a copy
            // by the command it landed before. Before one command, entries
            // and copies lie in the order the scene recorded them (`seq`).
            let mut path = path.clone();
            if !chunk.fresh {
                path.push(key_of(if place.bottom { 1 } else { 2 }, chunk.at));
                path.push(u64::from(chunk.seq));
                // The planes of one 3D context share their place in the
                // order: the nearest at the point lies on top.
                if let Some(depth) = place.depth {
                    path.extend([depth.key(p), u64::from(depth.order)]);
                }
            }
            let moved = moved + place.offset;
            let live = place.live.and_then(|id| self.nodes.live(id)).or(live);
            match &chunk.source {
                ChunkSource::List(list) => self.list(list, &path, inner, here, moved, live),
                ChunkSource::Leaf(leaf, range) if leaf.space == self.space => {
                    // A fresh leaf's entries are numbered on from the chunk's;
                    // a copied leaf's keep their own order.
                    let first = if chunk.fresh { i64::from(chunk.seq) - i64::from(range.start) } else { 0 };
                    self.leaf(leaf, range.clone(), &path, inner, here, moved, first, live)
                }
                ChunkSource::Leaf(..) => {}
            }
        }
    }

    /// Displacement of `node`'s content since it was recorded, device pixels,
    /// and its current clip. A node of the leaf itself moved with the copies
    /// of it (`moved`; a landed record moves its nodes, `paint_record::landing`),
    /// a node a copy landed under did not.
    fn shift(&self, node: Option<&HitNode>, scale: f32, moved: Point<ScaledPixels>) -> (Point<ScaledPixels>, Option<Bounds<ScaledPixels>>) {
        let Some(node) = node else { return (Point::default(), None) };
        match self.nodes.of(node.id) {
            Some((now, clip)) => {
                let d = now - node.at;
                (point(ScaledPixels(d.x.0 * scale), ScaledPixels(d.y.0 * scale)) - moved, Some(clip))
            }
            None => (Point::default(), None),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn leaf(&mut self, leaf: &HitLeaf, range: std::ops::Range<u32>, path: &Path, p: Point<ScaledPixels>, place: Place, moved: Point<ScaledPixels>, first: i64, live: Option<PlaneMap>) {
        // The point where entries moved by `shift` lie: under a live group
        // the group's inverse about where they lie now (the composite moves
        // the transform with the box, `live_group::projection`).
        let at = |shift: Point<ScaledPixels>| match live {
            Some(map) => map.apply(p - shift),
            None => Some(p - shift),
        };
        // Entries under different scroll nodes move apart: each distinct
        // shift maps the point for the entries that move by it (unmarked
        // entries by the node their copy landed under).
        let mut shifts: SmallVec<[Point<ScaledPixels>; 4]> = SmallVec::new();
        let landed = self.shift(place.node.as_ref(), leaf.scale, Point::default()).0;
        let own = leaf.nodes.iter().map(|node| self.shift(Some(node), leaf.scale, moved).0);
        for shift in std::iter::once(landed).chain(own) {
            if !shifts.contains(&shift) {
                shifts.push(shift);
            }
        }
        // A leaf none of whose shifts brings the point into its bounds is
        // culled before its index is built.
        if !shifts.iter().any(|shift| at(*shift).is_some_and(|q| leaf.may_hold(q))) {
            return;
        }
        let mut candidates = std::mem::take(&mut self.scratch);
        candidates.clear();
        // A leaf of one index node's entries (a box painted again on hover)
        // is scanned: its index would cost more than it saves.
        if leaf.entries.len() <= SCAN {
            for (i, entry) in leaf.entries.iter().enumerate() {
                if shifts.iter().any(|shift| at(*shift).is_some_and(|q| entry.rect.contains(&q))) {
                    candidates.push(i as u32);
                }
            }
        } else {
            let index = leaf.index();
            for shift in &shifts {
                if let Some(q) = at(*shift) {
                    index.containing(&leaf.entries, q, &mut candidates);
                }
            }
        }
        candidates.retain(|&i| range.contains(&i));
        let component = |i: u32| {
            let entry = &leaf.entries[i as usize];
            key_of(class_of(entry.aux), entry.at)
        };
        candidates.sort_unstable_by(|a, b| component(*b).cmp(&component(*a)).then(b.cmp(a)));
        candidates.dedup();
        for &i in &candidates {
            hit_counters::add(&hit_counters::CANDIDATES, 1);
            let mut key = path.clone();
            // Its number orders it among the copies landed before the same
            // command; it ends a key, so it lies above what it holds.
            key.extend([component(i), (i64::from(i) + first) as u64, u64::MAX]);
            if self.trace.is_none() && self.best.as_ref().is_some_and(|(best, _)| *best >= key) {
                break;
            }
            let found = self.test(leaf, i, &at, &place, moved);
            if let Some(trace) = &mut self.trace {
                let e = &leaf.entries[i as usize];
                trace.push(format!("{:?} owner={} rect={:?} hit={:?}", key, e.owner, e.rect, found.map(|t| t.key)));
                continue;
            }
            if let Some(target) = found {
                self.best = Some((key, target));
                break;
            }
        }
        self.scratch = candidates;
    }

    /// Entry `i` of `leaf` holds the point `at` gives for its shift exactly: its target.
    fn test(&self, leaf: &HitLeaf, i: u32, at: &dyn Fn(Point<ScaledPixels>) -> Option<Point<ScaledPixels>>, place: &Place, moved: Point<ScaledPixels>) -> Option<HitTarget> {
        let entry = &leaf.entries[i as usize];
        let (shift, clip) = match leaf.node(entry.aux) {
            Some(node) => self.shift(Some(node), leaf.scale, moved),
            None => self.shift(place.node.as_ref(), leaf.scale, Point::default()),
        };
        let q = at(shift)?;
        if !entry.rect.contains(&q) || clip.is_some_and(|c| !c.contains(&self.frame_point) && place.projection.is_none()) {
            return None;
        }
        let mut target = HitTarget { key: entry.owner, cursor: cursor_of(entry.aux), text: false };
        if entry.aux & SIDE == 0 {
            return Some(target);
        }
        let side = leaf.side(i)?;
        let local = side.inverse.map_or(q, |m| m.apply(q));
        if side.inverse.is_some() && !side.local.contains(&local) {
            return None;
        }
        if let Some(radii) = &side.radii
            && !in_rounded(&side.local, radii, local)
        {
            return None;
        }
        if side.clip.as_ref().is_some_and(|clip| !clip.contains(q)) {
            return None;
        }
        if let Some(inline) = &side.inline {
            let at = point(px(local.x.0 / leaf.scale), px(local.y.0 / leaf.scale));
            let (key, cursor) = inline.target_at(at)?;
            target = HitTarget { key, cursor: cursor.or(target.cursor), text: true };
        }
        Some(target)
    }
}
