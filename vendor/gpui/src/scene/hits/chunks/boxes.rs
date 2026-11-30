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

    /// Entries `range` (in order) as sources, each with its place in this
    /// list; a list cut by the range gives its parts.
    fn parts(&self, range: Range<u32>, out: &mut Vec<(ChunkSource, Place)>) {
        let mut first = 0;
        for chunk in &self.chunks {
            let n = chunk.entries();
            let (lo, hi) = (range.start.max(first) - first, range.end.min(first + n).saturating_sub(first));
            if lo < hi {
                match &chunk.source {
                    source if hi - lo == n => out.push((source.clone(), chunk.place)),
                    ChunkSource::Leaf(leaf, r) => out.push((ChunkSource::Leaf(leaf.clone(), r.start + lo..r.start + hi), chunk.place)),
                    ChunkSource::List(list) => {
                        let mut inner = Vec::new();
                        list.parts(lo..hi, &mut inner);
                        out.extend(inner.into_iter().map(|(source, place)| nest(chunk.place, source, place)));
                    }
                }
            }
            first += n;
            if first >= range.end {
                break;
            }
        }
    }
}

/// `source` placed by `inner` inside a copy placed by `outer`: one place,
/// or the source kept nested when the two compose no single one.
fn nest(outer: Place, source: ChunkSource, inner: Place) -> (ChunkSource, Place) {
    match outer.then(inner) {
        Some(place) => (source, place),
        None => {
            let chunk = HitChunk { source, at: 0, fresh: false, place: inner, seq: 0 };
            (ChunkSource::List(Rc::new(HitList::new(vec![chunk]))), outer)
        }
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

    /// The entries of the finished `source` between edges `edges` (what a
    /// range of boxes recorded), landed at command `at` with `place`: the
    /// source's whole list when they are all of it. No entry is copied; the
    /// copy's entries all stand before `at`.
    pub(crate) fn append_boxes(&mut self, source: &SceneHits, edges: Range<Edge>, at: usize, place: Place) {
        let Some(list) = source.sealed.clone() else { return };
        let (from, to) = (list.rank(edges.start), list.rank(edges.end));
        if from >= to {
            return;
        }
        if from == 0 && to == list.entries() {
            return self.append_list(&list, at, place);
        }
        self.seal_open();
        let mut place = place;
        place.node = place.node.or(self.landing);
        let mut parts = Vec::new();
        list.parts(from..to, &mut parts);
        for (source, inner) in parts {
            let (source, place) = nest(place, source, inner);
            self.push_chunk(HitChunk { source, at: at as u32, fresh: false, place, seq: 0 });
        }
    }
}
