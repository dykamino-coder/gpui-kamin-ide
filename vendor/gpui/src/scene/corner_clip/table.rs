//! KaminIDE patch: the rounded clips of a thread's scenes as a tree of
//! immutable, interned nodes, each primitive naming one by a 4-byte id.
//!
//! A node is the curve of one rounded box (`own`, never fused with another)
//! under its parent, the curve of the boxes around it; what a primitive is
//! drawn through is the node's chain (`resolved`, computed once when the node
//! is made). As in WebRender's clip tree (clip.rs:119-156: a node is an
//! interned clip item and a parent, a primitive holds a leaf id; intern.rs:271
//! gives one handle per key) a copy of a primitive copies its id, and paint
//! landing elsewhere names the curve of where it lands by building the chain
//! again from there (`rerooted`), as Blink's cached chunks name the clip node
//! of their place (paint_chunk.h:163). Unlike WebRender's epochs (intern.rs:
//! 332), a node lives exactly while a scene, a reservoir run or a window
//! holds it (`Curve`): paint records and layers outlive any number of frames.
//! The ids index one table per thread (its windows render there), which the
//! renderer uploads as is (`with_corner_clips`), 0 being no curve.

use super::CornerClip;
use crate::ScrollNodeId;
use gpui_util::collections::FxHashMap;
use std::{cell::RefCell, rc::Rc};

/// The rounded clip a primitive is drawn through, as the id of its node in
/// the thread's curve table; 0: none. Debug shows the curve, not the id.
#[derive(Clone, Copy, Default, PartialEq, Eq, Hash)]
#[repr(transparent)]
pub struct CurveId(pub u32);

impl CurveId {
    /// No curve.
    pub const NONE: Self = Self(0);

    /// Whether it names no curve.
    pub fn is_none(self) -> bool {
        self.0 == 0
    }

    /// The curve it draws through: every box of its chain at once.
    pub fn clip(self) -> CornerClip {
        TABLE.with(|table| table.borrow().clips.get(self.0 as usize).copied().unwrap_or_default())
    }
}

impl std::fmt::Debug for CurveId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self.is_none() {
            true => f.write_str("CurveId(none)"),
            false => write!(f, "{:?}", self.clip()),
        }
    }
}

/// A hold on a node of the curve table: the node and its chain live while
/// one is held. The default holds nothing (no curve).
#[derive(Clone, Default)]
pub struct Curve(Option<Rc<Node>>);

struct Node {
    id: u32,
    /// Holds the chain above.
    _parent: Curve,
}

impl Drop for Node {
    fn drop(&mut self) {
        // Freed when the table is next borrowed: a drop may run inside a borrow.
        let _ = DEAD.try_with(|dead| dead.borrow_mut().push(self.id));
    }
}

impl std::fmt::Debug for Curve {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.id().fmt(f)
    }
}

impl Curve {
    /// The node of one rounded clip around nothing else, outside any paint
    /// node (a renderer's test primitive names it by `id`).
    pub fn new(clip: CornerClip) -> Curve {
        Self::intern(clip, CurveId::NONE, None)
    }

    /// Its id.
    pub fn id(&self) -> CurveId {
        CurveId(self.0.as_ref().map_or(0, |node| node.id))
    }

    /// A hold on the live node `id` (nothing for none or a freed one).
    pub(crate) fn of(id: CurveId) -> Curve {
        TABLE.with(|table| table.borrow().held(id.0))
    }

    /// The node of a rounded box's curve `own` under `parent`, made while
    /// paint node `level` is open (its scroll step moves it); the same node
    /// for the same three. `own` none: `parent` itself.
    pub(crate) fn intern(own: CornerClip, parent: CurveId, level: Option<ScrollNodeId>) -> Curve {
        TABLE.with(|table| table.borrow_mut().intern(own, parent.0, level))
    }
}

/// The key a node is interned by.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Key {
    own: [u32; 12],
    parent: u32,
    level: Option<ScrollNodeId>,
}

impl Key {
    fn new(own: &CornerClip, parent: u32, level: Option<ScrollNodeId>) -> Self {
        let b = own.bounds;
        let head = [b.origin.x.0, b.origin.y.0, b.size.width.0, b.size.height.0];
        let mut bits = [0; 12];
        for (bit, value) in bits.iter_mut().zip(head.iter().chain(&own.radii_x).chain(&own.radii_y)) {
            *bit = value.to_bits();
        }
        Self { own: bits, parent, level }
    }
}

#[derive(Default)]
struct Slot {
    node: std::rc::Weak<Node>,
    own: CornerClip,
    parent: u32,
    level: Option<ScrollNodeId>,
}

struct Table {
    slots: Vec<Slot>,
    /// What a primitive with each id is drawn through (the GPU table).
    clips: Vec<CornerClip>,
    free: Vec<u32>,
    map: FxHashMap<Key, u32>,
    /// Changes whenever a node is made or freed.
    version: u64,
    /// Nodes made by landing paint, held until the frame holds them (`unpin`).
    pins: Vec<Curve>,
    pinned: gpui_util::collections::FxHashSet<u32>,
}

thread_local! {
    static TABLE: RefCell<Table> = RefCell::new(Table {
        slots: vec![Slot::default()],
        clips: vec![CornerClip::default()],
        free: Vec::new(),
        map: FxHashMap::default(),
        version: 0,
        pins: Vec::new(),
        pinned: Default::default(),
    });
    static DEAD: RefCell<Vec<u32>> = const { RefCell::new(Vec::new()) };
}

impl Table {
    fn held(&self, id: u32) -> Curve {
        Curve(self.slots.get(id as usize).and_then(|slot| slot.node.upgrade()))
    }

    /// Free the slots of the nodes dropped since.
    fn reap(&mut self) {
        let dead = DEAD.with(|dead| std::mem::take(&mut *dead.borrow_mut()));
        for id in dead {
            let slot = std::mem::take(&mut self.slots[id as usize]);
            self.map.remove(&Key::new(&slot.own, slot.parent, slot.level));
            self.clips[id as usize] = CornerClip::default();
            self.free.push(id);
            self.version += 1;
        }
    }

    /// A hold on `Curve::intern`'s node (on `parent` for no curve).
    fn intern(&mut self, own: CornerClip, parent: u32, level: Option<ScrollNodeId>) -> Curve {
        if own.is_none() {
            return self.held(parent);
        }
        let key = Key::new(&own, parent, level);
        if let Some(&id) = self.map.get(&key)
            && let Some(node) = self.slots[id as usize].node.upgrade()
        {
            return Curve(Some(node));
        }
        self.reap();
        let id = self.free.pop().unwrap_or_else(|| {
            self.slots.push(Slot::default());
            self.clips.push(CornerClip::default());
            (self.slots.len() - 1) as u32
        });
        let node = Rc::new(Node { id, _parent: self.held(parent) });
        self.slots[id as usize] = Slot { node: Rc::downgrade(&node), own, parent, level };
        self.clips[id as usize] = own.within(self.clips[parent as usize]).0;
        self.map.insert(key, id);
        self.version += 1;
        Curve(Some(node))
    }

    /// `intern` of a node made by landing paint: held until the frame holds
    /// it (`unpin`), so the id can travel through the copy first.
    fn interned(&mut self, own: CornerClip, parent: u32, level: Option<ScrollNodeId>) -> u32 {
        let curve = self.intern(own, parent, level);
        let id = curve.id().0;
        if id != 0 && self.pinned.insert(id) {
            self.pins.push(curve);
        }
        id
    }
}

mod landing;
pub use landing::with_corner_clips;
pub(crate) use landing::{mapped, moved, rerooted, stepped, unpin};

#[cfg(test)]
mod tests;
