//! KaminIDE patch: the hit entries of one scene as chunks: leaves it
//! painted, and leaves or lists of other scenes it copied commands from,
//! each with the placement of the copy. No entry is copied.

use super::{HitEntry, HitLeaf, HitNode, HitSide, NODE_MASK, PlaneMap, SIDE, hit_counters};
use crate::{Bounds, Point, ScaledPixels};
use std::ops::Range;
use std::rc::Rc;

/// Where a chunk's entries landed: a point `p` of the scene maps to the
/// source by `projection(p - offset)`; `clip` (scene coordinates) bounds
/// what the copy shows; `node` is the scroll node unmarked entries landed
/// under; `bottom`: the copy was painted in the bottom layer; `depth`: the
/// copy is a plane of a 3D rendering context, ordered among the context's
/// planes by its depth at the point.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Place {
    pub(crate) offset: Point<ScaledPixels>,
    pub(crate) clip: Option<Bounds<ScaledPixels>>,
    pub(crate) node: Option<HitNode>,
    pub(crate) projection: Option<PlaneMap>,
    pub(crate) bottom: bool,
    pub(crate) depth: Option<Depth>,
}

/// The depth of a 3D plane over the scene: `z = a·x + b·y + c` at a scene
/// point (device pixels), larger nearer the viewer (css-transforms-2 §3D
/// rendering contexts; Blink `PaintLayer::HitTestLayer` takes the plane
/// with the largest z offset at the point). Of planes at one depth the one
/// later in paint order (`order`) lies on top.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Depth {
    plane: [f32; 3],
    pub(crate) order: u32,
}

impl Depth {
    /// The plane through the projected corners `pts` (x, y, z); `None` for
    /// a plane seen edge-on.
    pub(crate) fn through(pts: &[[f32; 3]]) -> Option<Depth> {
        let p0 = *pts.first()?;
        let mut best: Option<[f32; 3]> = None;
        for w in pts[1..].windows(2) {
            let (u, v) = ([w[0][0] - p0[0], w[0][1] - p0[1], w[0][2] - p0[2]], [w[1][0] - p0[0], w[1][1] - p0[1], w[1][2] - p0[2]]);
            let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            if best.is_none_or(|b| n[2].abs() > b[2].abs()) {
                best = Some(n);
            }
        }
        let n = best?;
        let size = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        if !(n[2].abs() > 1e-6 * size) {
            return None;
        }
        let (a, b) = (-n[0] / n[2], -n[1] / n[2]);
        Some(Depth { plane: [a, b, p0[2] - a * p0[0] - b * p0[1]], order: 0 })
    }

    /// The plane's depth at `p` as a key component: larger nearer.
    pub(crate) fn key(&self, p: Point<ScaledPixels>) -> u64 {
        let [a, b, c] = self.plane;
        let z = a * p.x.0 + b * p.y.0 + c;
        if !z.is_finite() {
            return 0;
        }
        let bits = z.to_bits();
        u64::from(if bits & 0x8000_0000 != 0 { !bits } else { bits | 0x8000_0000 })
    }
}

impl Place {
    /// `inner` (a place inside a source) seen through `self` (where the
    /// source landed); `None` when they compose no single place (a plane
    /// map after a move, a plane's depth seen through a move or another
    /// plane).
    pub(crate) fn then(self, inner: Place) -> Option<Place> {
        if self.projection.is_some() && (inner.offset != Point::default() || inner.clip.is_some() || inner.projection.is_some()) {
            return None;
        }
        if inner.depth.is_some() && (self.offset != Point::default() || self.projection.is_some() || self.depth.is_some()) {
            return None;
        }
        let moved = inner.clip.map(|c| Bounds { origin: c.origin + self.offset, size: c.size });
        let clip = match (self.clip, moved) {
            (Some(a), Some(b)) => Some(a.intersect(&b)),
            (a, b) => a.or(b),
        };
        Some(Place {
            offset: self.offset + inner.offset,
            clip,
            node: inner.node.or(self.node),
            projection: inner.projection.or(self.projection),
            bottom: self.bottom || inner.bottom,
            depth: self.depth.or(inner.depth),
        })
    }
}

#[derive(Clone)]
pub(crate) enum ChunkSource {
    /// Entries `range` of a leaf.
    Leaf(Rc<HitLeaf>, Range<u32>),
    /// Every chunk of a finished scene (a record, a group, a plane, a copied scene).
    List(Rc<HitList>),
}

#[derive(Clone)]
pub(crate) struct HitChunk {
    pub(crate) source: ChunkSource,
    /// The command of the scene the chunk landed before; its entries keep
    /// their own order inside it.
    pub(crate) at: u32,
    /// Painted in this scene: the entries' own `at` count its commands.
    pub(crate) fresh: bool,
    pub(crate) place: Place,
    /// Where the chunk lies in the order the scene recorded entries and
    /// chunks (`SceneHits::seq`); a fresh chunk: the number of its first
    /// entry, the next ones follow it. A chunk and an entry before the same
    /// command lie in this order (an entry a box recorded before its
    /// children's records were copied lies under them).
    pub(crate) seq: u32,
}

/// The chunks of a finished scene.
#[derive(Default)]
pub(crate) struct HitList {
    pub(crate) chunks: Vec<HitChunk>,
}

impl HitList {
    /// The entries the scene painted itself, in the order it painted them:
    /// their leaf and index.
    pub(crate) fn painted(&self) -> impl Iterator<Item = (&Rc<HitLeaf>, u32)> {
        self.chunks.iter().filter(|c| c.fresh).flat_map(|c| match &c.source {
            ChunkSource::Leaf(leaf, range) => Some(range.clone().map(move |i| (leaf, i))),
            ChunkSource::List(_) => None,
        }).flatten()
    }
}

/// The hit entries of one scene.
#[derive(Default)]
pub(crate) struct SceneHits {
    chunks: Vec<HitChunk>,
    open: Option<Box<HitLeaf>>,
    sealed: Option<Rc<HitList>>,
    /// The scroll node commands copied now land under (`Frame::with_scene_node`).
    pub(crate) landing: Option<HitNode>,
    /// The next number in the order of what the scene recorded: entries,
    /// copied chunks and layers (`HitChunk::seq`).
    seq: u32,
    /// The number of the open leaf's first entry.
    open_seq: u32,
    /// The command the last entry or chunk stands before, and the number of
    /// the first one standing there (`SceneHits::standing`).
    here: (u32, u32),
}

impl SceneHits {
    pub(crate) fn clear(&mut self) {
        self.chunks.clear();
        self.open = None;
        self.sealed = None;
        self.landing = None;
        self.seq = 0;
        self.open_seq = 0;
        self.here = (0, 0);
    }

    /// One entry or chunk numbered `seq` stands before command `at`.
    fn stood(&mut self, at: u32, seq: u32) {
        if self.here.0 != at {
            self.here = (at, seq);
        }
    }

    /// Take the next number of the scene's order (a layer drawn now).
    pub(crate) fn next_seq(&mut self) -> u32 {
        self.seq += 1;
        self.seq - 1
    }

    /// Nothing recorded or copied yet: the next box is the scene's root.
    pub(crate) fn is_empty(&self) -> bool {
        self.chunks.is_empty() && self.open.is_none() && self.sealed.as_ref().is_none_or(|l| l.chunks.is_empty())
    }

    /// Record one entry painted now (`Window::record_hit`).
    pub(crate) fn push(&mut self, space: u64, scale: f32, mut entry: HitEntry, side: Option<HitSide>, node: Option<HitNode>) {
        if self.open.as_ref().is_some_and(|leaf| leaf.space != space || leaf.scale != scale) {
            self.seal_open();
        }
        if self.open.is_none() {
            self.open_seq = self.seq;
        }
        self.seq += 1;
        self.stood(entry.at, self.seq - 1);
        let leaf = self.open.get_or_insert_with(|| Box::new(HitLeaf::new(space, scale)));
        if let Some(node) = node {
            let at = leaf.nodes.iter().position(|n| *n == node).unwrap_or_else(|| {
                leaf.nodes.push(node);
                leaf.nodes.len() - 1
            });
            entry.aux |= (at as u32 + 1).min(NODE_MASK);
        }
        if let Some(side) = side {
            entry.aux |= SIDE;
            leaf.sides.push((leaf.entries.len() as u32, side));
        }
        let (r, b) = (entry.rect, &mut leaf.bounds);
        *b = [b[0].min(r.origin.x.0), b[1].min(r.origin.y.0), b[2].max(r.origin.x.0 + r.size.width.0), b[3].max(r.origin.y.0 + r.size.height.0)];
        leaf.entries.push(entry);
        hit_counters::add(&hit_counters::WRITTEN, 1);
    }

    fn seal_open(&mut self) {
        if let Some(leaf) = self.open.take() {
            let n = leaf.entries.len() as u32;
            let at = leaf.entries.first().map_or(0, |e| e.at);
            let source = ChunkSource::Leaf(Rc::new(*leaf), 0..n);
            self.chunks.push(HitChunk { source, at, fresh: true, place: Place::default(), seq: self.open_seq });
        }
    }

    /// The finished list (`Scene::finish`); idempotent.
    pub(crate) fn seal(&mut self) -> Rc<HitList> {
        self.seal_open();
        if self.chunks.is_empty()
            && let Some(sealed) = &self.sealed
        {
            return sealed.clone();
        }
        let mut chunks = self.sealed.take().map(|l| l.chunks.clone()).unwrap_or_default();
        chunks.append(&mut self.chunks);
        let list = Rc::new(HitList { chunks });
        self.sealed = Some(list.clone());
        list
    }

    /// The finished list, if the scene was finished.
    pub(crate) fn sealed(&self) -> Option<&Rc<HitList>> {
        self.sealed.as_ref().filter(|_| self.chunks.is_empty() && self.open.is_none())
    }

    /// A finished copy shares the list (`Scene::copy_finished`).
    pub(crate) fn shared(&self) -> Self {
        Self { sealed: self.sealed.clone(), seq: self.seq, ..Self::default() }
    }

    /// Take the entries out (a plane composited through its own map).
    pub(crate) fn take(&mut self) -> Rc<HitList> {
        let list = self.seal();
        self.clear();
        list
    }

    fn push_chunk(&mut self, mut chunk: HitChunk) {
        hit_counters::add(&hit_counters::CHUNKS, 1);
        chunk.seq = self.next_seq();
        self.stood(chunk.at, chunk.seq);
        self.chunks.push(chunk);
    }

    /// Entry `i` of `leaf` landed at command `at` with `place` (one route of
    /// a segment record: the box's fragment there).
    pub(crate) fn append_entry(&mut self, leaf: &Rc<HitLeaf>, i: u32, at: usize, place: Place) {
        self.seal_open();
        self.push_chunk(HitChunk { source: ChunkSource::Leaf(leaf.clone(), i..i + 1), at: at as u32, fresh: false, place, seq: 0 });
    }

    /// A copied chunk of another scene landed at command `at` through
    /// `outer` (one route of a segment record).
    pub(crate) fn append_copied(&mut self, chunk: &HitChunk, at: usize, outer: Place) {
        self.seal_open();
        let (source, place) = match outer.then(chunk.place) {
            Some(place) => (chunk.source.clone(), place),
            // Places that compose no single one: keep the chunk nested.
            None => {
                let inner = HitChunk { at: 0, fresh: false, ..chunk.clone() };
                (ChunkSource::List(Rc::new(HitList { chunks: vec![inner] })), outer)
            }
        };
        self.push_chunk(HitChunk { source, at: at as u32, fresh: false, place, seq: 0 });
    }

    /// The entries of a plane of a 3D rendering context landed at command
    /// `at` with `place` (its depth): every plane of one context takes the
    /// context's number `seq` (`next_seq`), so among them the depth at the
    /// point decides.
    pub(crate) fn append_plane(&mut self, list: &Rc<HitList>, at: usize, mut place: Place, seq: u32) {
        if list.chunks.is_empty() {
            return;
        }
        self.seal_open();
        place.node = place.node.or(self.landing);
        hit_counters::add(&hit_counters::CHUNKS, 1);
        self.chunks.push(HitChunk { source: ChunkSource::List(list.clone()), at: at as u32, fresh: false, place, seq });
    }

    /// The whole of `list` landed at command `at` with `place`.
    pub(crate) fn append_list(&mut self, list: &Rc<HitList>, at: usize, mut place: Place) {
        if list.chunks.is_empty() {
            return;
        }
        self.seal_open();
        place.node = place.node.or(self.landing);
        // A list that is one list: name the inner one, so copies of copies
        // stay one level deep.
        if let [only] = &list.chunks[..]
            && let ChunkSource::List(inner) = &only.source
            && let Some(composed) = place.then(only.place)
        {
            let source = ChunkSource::List(inner.clone());
            return self.push_chunk(HitChunk { source, at: at as u32, fresh: false, place: composed, seq: 0 });
        }
        self.push_chunk(HitChunk { source: ChunkSource::List(list.clone()), at: at as u32, fresh: false, place, seq: 0 });
    }

    /// The entries of the finished `source` seen through a presentation of
    /// its commands (`Scene::transform_vector`, `transform_affine`):
    /// `inverse` maps a point of this scene back to the source (device
    /// pixels). The copy names them; none is moved.
    pub(crate) fn present(&mut self, source: &SceneHits, inverse: &crate::TransformationMatrix) {
        let Some(list) = source.sealed().cloned() else { return };
        let (r, t) = (inverse.rotation_scale, inverse.translation);
        let map = PlaneMap([r[0][0], r[0][1], t[0], r[1][0], r[1][1], t[1], 0., 0., 1.]);
        self.append_list(&list, 0, Place { projection: Some(map), ..Place::default() });
    }

    /// The entries of commands `ops` of the finished `source`, landed at
    /// command `at` with `place`: the source's whole list when the range
    /// holds all of it, else its chunks in the range — no entry is copied.
    pub(crate) fn append_range(&mut self, source: &SceneHits, ops: Range<usize>, at: usize, place: Place) {
        let Some(list) = source.sealed.clone() else { return };
        let (start, end) = (ops.start as u32, ops.end as u32);
        let inside = |c: &HitChunk| match &c.source {
            ChunkSource::Leaf(leaf, range) if c.fresh => {
                let entries = &leaf.entries[range.start as usize..range.end as usize];
                entries.first().is_none_or(|e| e.at >= start) && entries.last().is_none_or(|e| e.at < end)
            }
            _ => c.at >= start && c.at < end,
        };
        if list.chunks.iter().all(inside) {
            return self.append_list(&list, at, place);
        }
        self.seal_open();
        let mut place = place;
        place.node = place.node.or(self.landing);
        for chunk in &list.chunks {
            let picked = match &chunk.source {
                ChunkSource::Leaf(leaf, range) if chunk.fresh => {
                    let entries = &leaf.entries[range.start as usize..range.end as usize];
                    let from = range.start + entries.partition_point(|e| e.at < start) as u32;
                    let to = range.start + entries.partition_point(|e| e.at < end) as u32;
                    (from < to).then(|| ChunkSource::Leaf(leaf.clone(), from..to))
                }
                source => (chunk.at >= start && chunk.at < end).then(|| source.clone()),
            };
            let Some(picked) = picked else { continue };
            let chunk = match place.then(chunk.place) {
                Some(composed) => HitChunk { source: picked, at: at as u32, fresh: false, place: composed, seq: 0 },
                // A plane map over a placed chunk: keep it nested.
                None => {
                    let inner = HitChunk { source: picked, at: 0, fresh: false, place: chunk.place, seq: 0 };
                    let list = Rc::new(HitList { chunks: vec![inner] });
                    HitChunk { source: ChunkSource::List(list), at: at as u32, fresh: false, place, seq: 0 }
                }
            };
            self.push_chunk(chunk);
        }
    }

    /// How much of the scene's order stands before command `at` so far
    /// (`PaintIndex::hit_index`): what boxes before an index recorded there.
    /// It counts from the command, so boxes recorded elsewhere leave it.
    pub(crate) fn standing(&self, at: usize) -> u32 {
        if self.here.0 == at as u32 { self.seq - self.here.1 } else { 0 }
    }

    /// The entries and chunks of the finished `source` that a range of boxes
    /// recorded, landed at command `at` with `place`: those before commands
    /// `ops`, but before its first command only past what boxes before it
    /// recorded there, and before the command after it only what its own
    /// boxes recorded there (`standing`): an entry of an empty last box stands
    /// before the next box's command too. No entry is copied.
    pub(crate) fn append_boxes(&mut self, source: &SceneHits, ops: Range<usize>, standing: (u32, u32), at: usize, place: Place) {
        let Some(list) = source.sealed.clone() else { return };
        let first = |p: u32| {
            let last = |c: &HitChunk| match &c.source {
                ChunkSource::Leaf(leaf, range) if c.fresh && range.end > range.start => leaf.entries[range.end as usize - 1].at,
                _ => c.at,
            };
            match list.chunks.get(list.chunks.partition_point(|c| last(c) < p)) {
                None => source.seq,
                Some(c @ HitChunk { source: ChunkSource::Leaf(leaf, range), fresh: true, .. }) => {
                    c.seq + leaf.entries[range.start as usize..range.end as usize].partition_point(|e| e.at < p) as u32
                }
                Some(c) => c.seq,
            }
        };
        let edge = |p: usize, n: u32| {
            let (lo, hi) = (first(p as u32), first(p as u32 + 1));
            lo + n.min(hi.saturating_sub(lo))
        };
        let start = edge(ops.start, standing.0);
        let seqs = start..edge(ops.end, standing.1).max(start);
        let base = self.seq;
        let span = seqs.end - seqs.start;
        self.append_numbered(&list, seqs, at, place);
        self.seq = self.seq.max(base + span);
    }

    fn append_numbered(&mut self, list: &Rc<HitList>, seqs: Range<u32>, at: usize, place: Place) {
        let base = self.seq;
        // The part of a chunk in `seqs`: its source and its first number.
        let part = |c: &HitChunk| match &c.source {
            ChunkSource::Leaf(leaf, range) if c.fresh => {
                let (first, n) = (c.seq, range.end - range.start);
                let (lo, hi) = (first.max(seqs.start), (first + n).min(seqs.end));
                let picked = range.start + (lo - first)..range.start + (hi.max(lo) - first);
                (lo < hi).then(|| (ChunkSource::Leaf(leaf.clone(), picked), lo))
            }
            source => seqs.contains(&c.seq).then(|| (source.clone(), c.seq)),
        };
        let whole = |c: &HitChunk| match &c.source {
            ChunkSource::Leaf(_, range) if c.fresh => c.seq >= seqs.start && c.seq + (range.end - range.start) <= seqs.end,
            _ => seqs.contains(&c.seq),
        };
        if list.chunks.iter().all(whole) {
            return self.append_list(list, at, place);
        }
        self.seal_open();
        let mut place = place;
        place.node = place.node.or(self.landing);
        for chunk in &list.chunks {
            let Some((picked, first)) = part(chunk) else { continue };
            let seq = base + (first - seqs.start);
            let chunk = match place.then(chunk.place) {
                Some(composed) => HitChunk { source: picked, at: at as u32, fresh: false, place: composed, seq },
                // A plane map over a placed chunk: keep it nested.
                None => {
                    let inner = HitChunk { source: picked, at: 0, fresh: false, place: chunk.place, seq: 0 };
                    let list = Rc::new(HitList { chunks: vec![inner] });
                    HitChunk { source: ChunkSource::List(list), at: at as u32, fresh: false, place, seq }
                }
            };
            hit_counters::add(&hit_counters::CHUNKS, 1);
            self.stood(chunk.at, chunk.seq);
            self.chunks.push(chunk);
        }
    }

    /// Bytes this scene's own leaves hold (shared lists are counted once,
    /// by the scene that painted them).
    pub(crate) fn bytes(&self) -> usize {
        let own = |c: &HitChunk| match &c.source {
            ChunkSource::Leaf(leaf, _) if c.fresh => leaf.bytes(),
            _ => size_of::<HitChunk>(),
        };
        let sealed = self.sealed.iter().flat_map(|l| l.chunks.iter());
        sealed.chain(&self.chunks).map(own).sum::<usize>() + self.open.as_ref().map_or(0, |l| l.bytes())
    }
}
