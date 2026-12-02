//! KaminIDE patch: layers inside a frame scene (`scene::layer`).
//!
//! The frame takes one command per layer (`PaintOperation::Layer`) that names
//! the host's layer weakly, and one slot that holds the content it draws
//! strongly from its draw to its present (`Scene::release_layers`). A frame
//! that replays the command reads the host's current content.

use super::{LayerCell, LayerHandle, SceneLayer, layer_counters};
use crate::scene::{BOTTOM_LAYER, Bounds, DrawOrder, ORDER_STEP, PaintOperation, ScaledPixels, Scene};
use std::rc::{Rc, Weak};
use std::sync::atomic::Ordering::Relaxed;

/// A layer in a frame scene: its order there, the host's layer and, from the
/// frame's draw to its present, the content the frame draws.
pub(crate) struct LayerSlot {
    pub(crate) order: DrawOrder,
    pub(crate) cell: Weak<LayerCell>,
    pub(crate) held: Option<Rc<SceneLayer>>,
    /// Id and version of the content the frame drew: after its present the
    /// next frame finds that content again only by them (`damage::shift`).
    pub(crate) drawn: (u64, u64),
    /// The command of the frame scene the layer draws at (its hit entries
    /// lie there in composition order, `hits`).
    pub(crate) at: u32,
    /// Its number in the scene's order of entries and copies before the same
    /// command (`hits::HitChunk::seq`).
    pub(crate) seq: u32,
}

/// Id and version of a layer's content.
fn drawn(content: &SceneLayer) -> (u64, u64) {
    (content.id, content.version)
}

/// The command of a layer in a frame scene: the host's layer, its bounds in
/// the frame (clipped by the content mask) and its order there.
#[derive(Clone)]
pub(crate) struct LayerOp {
    pub(crate) cell: Weak<LayerCell>,
    pub(crate) bounds: Bounds<ScaledPixels>,
    pub(crate) order: DrawOrder,
}

impl Scene {
    /// Add the current content of `layer` to this scene, ordered like one
    /// primitive of `bounds` (already clipped by the content mask).
    pub(crate) fn insert_layer(&mut self, layer: &LayerHandle, bounds: Bounds<ScaledPixels>) {
        if bounds.is_empty() {
            return;
        }
        crate::window::ink_add(&self.ink, self.ink_scope, bounds);
        crate::window::scoped_ink(self.ink_scope, |sink| sink.add_in(self.ink_scope, bounds));
        let order = match self.layer_stack.last().copied() {
            Some(BOTTOM_LAYER) => {
                self.bottom_seq = (self.bottom_seq + 1).min(ORDER_STEP - 1);
                ORDER_STEP + self.bottom_seq
            }
            Some(order) => order,
            None => self.tree_mut().insert(bounds) * ORDER_STEP,
        };
        // A recorded layer is new paint: its damage is all of it.
        layer.0.damage.take();
        self.book.fresh += 1;
        let cell = Rc::downgrade(&layer.0);
        let at = self.paint_operations.len() as u32;
        self.paint_operations.push(PaintOperation::Layer(LayerOp { cell: cell.clone(), bounds, order }));
        let held = layer.content();
        let seq = self.hits.next_seq();
        self.book.layers.push(LayerSlot { order, cell, drawn: drawn(&held), held: Some(held), at, seq });
    }

    /// Add the slot of a replayed layer command (its order already set);
    /// `false` when the host dropped the layer, which then draws nothing.
    pub(crate) fn push_layer_slot(&mut self, op: &LayerOp) -> bool {
        let Some(cell) = op.cell.upgrade() else {
            return false;
        };
        let held = cell.content.borrow().clone();
        if let Some(rect) = cell.damage.take() {
            self.book.layer_damage = Some(self.book.layer_damage.map_or(rect, |d| d.union(&rect)));
        }
        // Called as the command is pushed: it lands at the end.
        let at = self.paint_operations.len() as u32;
        let seq = self.hits.next_seq();
        self.book.layers.push(LayerSlot { order: op.order, cell: op.cell.clone(), drawn: drawn(&held), held: Some(held), at, seq });
        true
    }

    /// KaminIDE patch: the hit entries of every layer this scene draws, with
    /// the command each draws at and whether it lies in the bottom layer.
    pub(crate) fn layer_hits(&self) -> Vec<(u32, u32, bool, Rc<crate::scene::hits::HitList>)> {
        let content = |slot: &LayerSlot| slot.held.clone().or_else(|| slot.cell.upgrade().map(|cell| cell.content.borrow().clone()));
        self.book
            .layers
            .iter()
            .filter_map(|slot| {
                let list = content(slot)?.scene.hits.sealed()?.clone();
                Some((slot.at, slot.seq, slot.order > ORDER_STEP && slot.order < 2 * ORDER_STEP, list))
            })
            .collect()
    }

    /// The content of layer `index` (`PrimitiveBatch::Layer`), while the scene
    /// holds it: its scene, id and version.
    pub fn layer(&self, index: usize) -> Option<&SceneLayer> {
        self.book.layers.get(index)?.held.as_deref()
    }

    /// The content of every layer this scene draws: what it holds, or after
    /// its present the host's current content (tests and snapshots read it).
    pub fn layer_contents(&self) -> Vec<Rc<SceneLayer>> {
        let current = |slot: &LayerSlot| slot.cell.upgrade().map(|cell| cell.content.borrow().clone());
        self.book.layers.iter().filter_map(|slot| slot.held.clone().or_else(|| current(slot))).collect()
    }

    /// The content layer `index` draws (`PrimitiveBatch::Layer`): what the
    /// scene holds, or after its present the host's current content, as
    /// `layer_contents` reads it (tests read a frame after its present).
    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn layer_content(&self, index: usize) -> Option<Rc<SceneLayer>> {
        let slot = self.book.layers.get(index)?;
        slot.held.clone().or_else(|| slot.cell.upgrade().map(|cell| cell.content.borrow().clone()))
    }

    /// Number of layers this scene draws.
    pub fn layer_count(&self) -> usize {
        self.book.layers.len()
    }

    /// The scene was presented: let the content of its layers go, so a write
    /// before the next draw does not copy it.
    pub(crate) fn release_layers(&mut self) {
        for slot in &mut self.book.layers {
            slot.held = None;
        }
        // The sources served this frame's damage (`damage::shift`), noted
        // before its draw: no later write copies them.
        self.book.layer_sources.clear();
    }

    /// Keep `source`, the content a layer recorded now replays from, until
    /// this frame is presented: it is what the last frame drew of that layer,
    /// and the comparison of a scroll step reads it (`damage::shift`).
    pub(crate) fn keep_layer_source(&mut self, source: &Rc<SceneLayer>) {
        if !self.book.layer_sources.iter().any(|s| Rc::ptr_eq(s, source)) {
            self.book.layer_sources.push(source.clone());
        }
    }

    /// The content `slot` of `previous` drew, while it is known: still held,
    /// or a source this scene kept or a layer it draws, of the same id and version.
    pub(crate) fn drawn_layer<'a>(&'a self, previous: &'a Scene, slot: usize) -> Option<&'a SceneLayer> {
        let slot = previous.book.layers.get(slot)?;
        if let Some(held) = slot.held.as_deref() {
            return Some(held);
        }
        // A layer this frame did not record again holds that same content.
        let current = self.book.layers.iter().filter_map(|s| s.held.as_deref());
        self.book.layer_sources.iter().map(|s| &**s).chain(current).find(|s| drawn(s) == slot.drawn)
    }

    /// Hold the layers' current content again to present this scene once more.
    pub(crate) fn hold_layers(&mut self) {
        for slot in &mut self.book.layers {
            if slot.held.is_none() {
                slot.held = slot.cell.upgrade().map(|cell| cell.content.borrow().clone());
            }
        }
    }

    /// Primitives of every kind, the layers' included.
    pub fn primitive_count(&self) -> usize {
        self.shadows.len()
            + self.quads.len()
            + self.paths.len()
            + self.underlines.len()
            + self.monochrome_sprites.len()
            + self.subpixel_sprites.len()
            + self.polychrome_sprites.len()
            + self.surfaces.len()
            + self.book.layers.iter().filter_map(|s| s.held.as_ref()).map(|l| l.scene.primitive_count()).sum::<usize>()
    }

    /// `finish`, returning where each quad moved (`moved[old] == new`).
    pub(crate) fn finish_tracking_quads(&mut self) -> Vec<u32> {
        let mut by_order: Vec<u32> = (0..self.quads.len() as u32).collect();
        // Stable, as `finish`'s sort: equal orders keep paint order.
        by_order.sort_by_key(|&at| self.quads[at as usize].order);
        let quads = by_order.iter().map(|&at| self.quads[at as usize]).collect();
        self.quads = quads;
        let mut moved = vec![0; by_order.len()];
        for (new, &old) in by_order.iter().enumerate() {
            moved[old as usize] = new as u32;
        }
        self.finish();
        moved
    }

    /// A copy of a finished layer or group scene (a write's copy on write);
    /// nested groups are shared handles.
    pub(crate) fn copy_finished(&self) -> Scene {
        Scene {
            book: Box::new(super::super::SceneBook { images: self.book.images.clone(), curves: self.book.curves.clone(), gradients: self.book.gradients.clone(),
                gradient_values: self.book.gradient_values.clone(), ..Default::default() }),
            paint_operations: self.paint_operations.clone(),
            primitive_bounds: self.primitive_bounds.clone(),
            shadows: self.shadows.clone(),
            quads: self.quads.clone(),
            paths: self.paths.clone(),
            underlines: self.underlines.clone(),
            monochrome_sprites: self.monochrome_sprites.clone(),
            subpixel_sprites: self.subpixel_sprites.clone(),
            polychrome_sprites: self.polychrome_sprites.clone(),
            surfaces: self.surfaces.clone(),
            groups: self.groups.clone(),
            in_group: self.in_group,
            // The copy keeps the scroll marks and the space ranges recorded in
            // the layer count in (`scroll_marks::SceneSpace`).
            scroll: super::super::scroll_marks::ScrollBook {
                marks: self.scroll.marks.clone(),
                space: self.scroll.space,
                ..Default::default()
            },
            // KaminIDE patch: a value write keeps where the boxes lie.
            hits: self.hits.shared(),
            ..Scene::default()
        }
    }

    /// Order the layers for batching (`finish`).
    pub(crate) fn finish_layers(&mut self) {
        let layers = &self.book.layers;
        self.book.layer_order.clear();
        self.book.layer_order.extend(0..layers.len() as u32);
        self.book.layer_order.sort_by_key(|&at| layers[at as usize].order);
    }

    /// What this finished frame changed against `previous`, the frame it
    /// replays (`damage`). Platform-neutral: a renderer or a CPU backend may
    /// raster only the damage, and a frame whose damage is off screen needs
    /// no raster at all.
    pub(crate) fn note_damage(&mut self, previous: &Scene) {
        let same = self.book.fresh == 0
            && self.hoisted_backdrops.is_empty()
            && self.paint_operations.len() == previous.paint_operations.len()
            && self.book.layers.len() == previous.book.layers.len()
            && self.book.layers.iter().zip(&previous.book.layers).all(|(a, b)| {
                a.order == b.order && Weak::ptr_eq(&a.cell, &b.cell)
            });
        // A group's image is painted from its own scene, which the layer
        // writes do not track: with groups the damage holds only once the
        // groups are matched (`note_frame_damage_moved`).
        let grouped = !self.groups.is_empty() || !previous.groups.is_empty();
        self.book.damage = (same && !grouped).then_some(self.book.layer_damage);
        self.book.grouped_damage = (same && grouped).then_some(self.book.layer_damage);
    }

    /// The device-pixel rectangle this frame changed against the frame
    /// before it: `Some(None)` — nothing, `Some(Some(r))` — only `r` (values
    /// written into its layers), `None` — unknown (new paint).
    pub fn damage(&self) -> Option<Option<Bounds<ScaledPixels>>> {
        self.book.damage
    }

    /// Count `n` primitives copied from an earlier scene.
    pub(crate) fn count_copied(n: usize) {
        layer_counters::PRIMITIVES_COPIED.fetch_add(n as u64, Relaxed);
    }
}
