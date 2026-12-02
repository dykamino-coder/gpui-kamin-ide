//! KaminIDE patch: the curve of copied paint where it lands, by building
//! the chain of its node again from there. Every result is a node of the
//! table (the same id for the same chain), held until the frame holds it.

use super::{CornerClip, CurveId, DEAD, TABLE, Table};
use crate::{Point, ScaledPixels, ScrollNodeId};

impl Table {
    fn moved(&mut self, id: u32, offset: Point<ScaledPixels>) -> u32 {
        if id == 0 {
            return 0;
        }
        let (own, parent, level) = self.of(id);
        let moved = self.moved(parent, offset);
        self.interned(own.moved(offset), moved, level)
    }

    fn mapped(&mut self, id: u32, map: &dyn Fn(CornerClip) -> CornerClip) -> u32 {
        if id == 0 {
            return 0;
        }
        let (own, parent, level) = self.of(id);
        let mapped = self.mapped(parent, map);
        self.interned(map(own), mapped, level)
    }

    /// `None`: the chain does not pass through `from`.
    fn rerooted(&mut self, id: u32, from: u32, to: u32, level: Option<ScrollNodeId>) -> Option<u32> {
        if id == from {
            return Some(to);
        }
        if id == 0 {
            return None;
        }
        let (own, parent, at) = self.of(id);
        let landed = self.rerooted(parent, from, to, level)?;
        // A record's own level is the one it lands at.
        let level = if from == 0 && at.is_none() { level } else { at };
        if landed == parent && level == at {
            return Some(id);
        }
        Some(self.interned(own, landed, level))
    }

    fn stepped(&mut self, id: u32, node: ScrollNodeId, boundary: u32) -> u32 {
        let (own, parent, level) = self.of(id);
        if id == 0 || level != Some(node) {
            return boundary;
        }
        let landed = self.stepped(parent, node, boundary);
        if landed == parent { id } else { self.interned(own, landed, level) }
    }

    fn of(&self, id: u32) -> (CornerClip, u32, Option<ScrollNodeId>) {
        let slot = &self.slots[id as usize];
        (slot.own, slot.parent, slot.level)
    }
}

/// `id`'s chain moved by `offset`: the boxes of a primitive moved with it.
pub(crate) fn moved(id: CurveId, offset: Point<ScaledPixels>) -> CurveId {
    if id.is_none() || offset == Point::default() {
        return id;
    }
    TABLE.with(|table| CurveId(table.borrow_mut().moved(id.0, offset)))
}

/// `id`'s chain with each curve through `map` (an axis-aligned map of the
/// device; a curve it turns into none is left out).
pub(crate) fn mapped(id: CurveId, map: &dyn Fn(CornerClip) -> CornerClip) -> CurveId {
    if id.is_none() {
        return id;
    }
    TABLE.with(|table| CurveId(table.borrow_mut().mapped(id.0, map)))
}

/// `id`'s chain landed in the place `to`, from the place `from` it was
/// drawn in (the moved copy's place if the copy moved): the nodes below
/// `from` under `to`. From none (a paint record, which holds only its own
/// boxes' curves), every chain lands under `to`, its own level taking
/// `level`, the paint node open where it lands. A chain not passing through
/// `from` is not in that place's paint (deferred paint of a box outside):
/// left as it is.
pub(crate) fn rerooted(id: CurveId, from: CurveId, to: CurveId, level: Option<ScrollNodeId>) -> CurveId {
    if from == to && (level.is_none() || !from.is_none()) {
        return id;
    }
    TABLE.with(|table| CurveId(table.borrow_mut().rerooted(id.0, from.0, to.0, level).unwrap_or(id.0)))
}

/// `id`'s chain as a scroll step of paint node `node` draws it: the curves
/// of the boxes inside the node (moved with its paint) under `boundary`,
/// the curve of the node's clip chain where it is now, instead of the one
/// it was drawn under.
pub(crate) fn stepped(id: CurveId, node: ScrollNodeId, boundary: CurveId) -> CurveId {
    TABLE.with(|table| CurveId(table.borrow_mut().stepped(id.0, node, boundary.0)))
}

/// Let go of the nodes landing made: the frame's scenes hold what they use.
pub(crate) fn unpin() {
    let pins = TABLE.with(|table| {
        let mut table = table.borrow_mut();
        table.pinned.clear();
        std::mem::take(&mut table.pins)
    });
    drop(pins);
}

/// Run `f` with the table's version and the curve of every id (the GPU
/// table, `CornerClip` per id; 0 clips nothing).
pub fn with_corner_clips<R>(f: impl FnOnce(u64, &[CornerClip]) -> R) -> R {
    TABLE.with(|table| {
        let mut table = table.borrow_mut();
        if DEAD.with(|dead| !dead.borrow().is_empty()) {
            table.reap();
        }
        f(table.version, &table.clips)
    })
}
