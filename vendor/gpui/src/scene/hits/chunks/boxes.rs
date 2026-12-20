//! KaminIDE patch: the hit entries a range of boxes recorded. A range's
//! edges stand in the order of the scene's entries (`Edge`): an entry of a
//! box that paints no command stands before the next command, where the
//! entries of the boxes after it stand too, and the edge tells them apart.

use super::{ChunkSource, HitChunk, HitList, Place, SceneHits};
use std::ops::Range;
use std::rc::Rc;

/// An edge in the order of a scene's entries: the command they stand
/// before, and how many of the entries standing there lie ahead of it
/// (`SceneHits::standing` when it was recorded).
pub(crate) type Edge = (u32, u32);

impl HitChunk {
    /// How many entries it holds.
    pub(crate) fn entries(&self) -> u32 {
        match &self.source {
            ChunkSource::Leaf(_, range) => range.end - range.start,
            ChunkSource::List(list) => list.entries(),
        }
    }
}

impl HitList {
    pub(crate) fn entries(&self) -> u32 {
        *self.entries.get_or_init(|| self.chunks.iter().map(HitChunk::entries).sum())
    }

    /// How many entries lie ahead of `edge`: entries stand in the order of
    /// their commands (a copy's before the command it landed before).
    fn rank(&self, (at, ahead): Edge) -> u32 {
        let (mut before, mut there) = (0, 0);
        for chunk in &self.chunks {
            match &chunk.source {
                ChunkSource::Leaf(leaf, range) if chunk.fresh => {
                    let entries = &leaf.entries[range.start as usize..range.end as usize];
                    let (lo, hi) = (entries.partition_point(|e| e.at < at), entries.partition_point(|e| e.at <= at));
                    before += lo as u32;
                    there += (hi - lo) as u32;
                    if hi < entries.len() {
                        break;
                    }
                }
                _ if chunk.at < at => before += chunk.entries(),
                _ if chunk.at == at => there += chunk.entries(),
                _ => break,
            }
        }
        before + ahead.min(there)
    }

    /// Entries `range` (in order) as a list of this list's chunks cut by the
    /// range: each part keeps its place, its command and its number in this
    /// list's order (`HitChunk::seq`), a cut list is cut the same way. The
    /// part orders its entries exactly as they ordered here: the planes of a
    /// 3D context still share their number and meet by depth, a nested copy
    /// stays nested.
    fn slice(&self, range: Range<u32>) -> HitList {
        let mut chunks = Vec::new();
        let mut first = 0;
        for chunk in &self.chunks {
            let n = chunk.entries();
            let (lo, hi) = (range.start.max(first) - first, range.end.min(first + n).saturating_sub(first));
            if lo < hi {
                let (source, seq) = match &chunk.source {
                    source if hi - lo == n => (source.clone(), chunk.seq),
                    // A fresh leaf numbers its entries on from the chunk's.
                    ChunkSource::Leaf(leaf, r) => {
                        let seq = if chunk.fresh { chunk.seq + lo } else { chunk.seq };
                        (ChunkSource::Leaf(leaf.clone(), r.start + lo..r.start + hi), seq)
                    }
                    ChunkSource::List(list) => (ChunkSource::List(Rc::new(list.slice(lo..hi))), chunk.seq),
                };
                chunks.push(HitChunk { source, at: chunk.at, fresh: chunk.fresh, place: chunk.place, seq });
            }
            first += n;
            if first >= range.end {
                break;
            }
        }
        HitList::new(chunks)
    }
}

impl SceneHits {
    /// How many entries stand before command `at` so far (an edge there,
    /// `PaintIndex::hit_index`).
    pub(crate) fn standing(&self, at: usize) -> u32 {
        if self.here.0 == at as u32 { self.here.1 } else { 0 }
    }

    /// How many entries of the finished scene lie between edges `from` and
    /// `to` (a range inside a copied one lies that far into the copy).
    pub(crate) fn between(&self, from: Edge, to: Edge) -> u32 {
        self.sealed().map_or(0, |list| list.rank(to).saturating_sub(list.rank(from)))
    }

    /// Whether the entries between edges `inner` lie between edges `outer`
    /// of the finished scene (a record inside a copied range): entries that
    /// stand before one command are told apart by their order, not by the
    /// commands, listeners or states around them.
    pub(crate) fn holds(&self, outer: Range<Edge>, inner: Range<Edge>) -> bool {
        let Some(list) = self.sealed() else { return true };
        let [a, b, c, d] = [outer.start, inner.start, inner.end, outer.end].map(|edge| list.rank(edge));
        a <= b && b <= c && c <= d
    }

    /// The entries of the finished `source` between edges `edges` (what a
    /// range of boxes recorded), landed at command `at` with `place`, as one
    /// copy: the source's whole list when they are all of it, else the part
    /// of its list they are (`HitList::slice`), which orders them as the
    /// source did. No entry is copied; the copy's entries all stand before
    /// `at`.
    pub(crate) fn append_boxes(&mut self, source: &SceneHits, edges: Range<Edge>, at: usize, place: Place) {
        let Some(list) = source.sealed.clone() else { return };
        let (from, to) = (list.rank(edges.start), list.rank(edges.end));
        if from >= to {
            return;
        }
        if from == 0 && to == list.entries() {
            return self.append_list(&list, at, place);
        }
        let part = list.slice(from..to);
        let landed = Place { node: place.node.or(self.landing), ..place };
        // A run of one leaf: name it, as a copy of one list names the inner one.
        if let [only] = &part.chunks[..]
            && let ChunkSource::Leaf(..) = only.source
            && let Some(place) = landed.then(only.place)
        {
            self.seal_open();
            return self.push_chunk(HitChunk { source: only.source.clone(), at: at as u32, fresh: false, place, seq: 0 });
        }
        self.append_list(&Rc::new(part), at, place);
    }
}
