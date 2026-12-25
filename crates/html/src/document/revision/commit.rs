//! Публикация ревизии без перерасчёта стиля по повреждению пакета (`Plan`).
//!
//! Повреждение решает, что делает следующий кадр, как change hint у Gecko
//! (`RestyleManager.cpp:3699`: без подсказки кадр не работает вовсе) и restyle
//! damage у Servo (`layout_impl.rs:861`, `can_skip_reflow_request_entirely`):
//! - `Clean` — пакет не меняет ни одного значения, которое читает сборка кадра:
//!   атрибуты элементов без коробки (`html`, `display: none`) или только
//!   `class` и `data-*` (`neutral`), которые читают лишь селекторы и `attr()`
//!   каскада, уже доказавшие, что от них ничего не зависит. Дерево коробок —
//!   прежнее или с новыми атрибутами (тогда оно равно свежей сборке по
//!   значению), значения документа те же, поэтому ревизия сохраняет
//!   сохраняемый кадр и факты раскладки: следующий кадр — повтор записанного.
//! - `Patched` — копия путей к правленым коробкам (`patch`); у новой ревизии
//!   новый сохраняемый кадр, а факты прошлого дерева служат основой фактов
//!   нового (`DocState::adopting`): обходятся только новые списки детей.
//! - `Restyled` — копия путей к перестилизованным коробкам. Если изменились
//!   только значения, которые берёт слой сцены документа (`paint_damage`),
//!   они пишутся в слой (`layer_write`), а ревизия сохраняет кадр, как
//!   `Clean`; иначе — новый сохраняемый кадр, как `Patched`.

use crate::document::{Document, bound_contract};
use crate::{dom::Node, paint::box_tree::styled, style::computed::Damage};
use kamin_style::journal::Work::{Build, Layout};
use std::rc::Rc;

mod adopt;

/// COW paths changed by attribute writes. A paint restyle can also copy
/// paths to boxes whose attributes did not change.
pub(super) struct Edited {
    pub(super) nodes: Vec<Node>,
    pub(super) attrs: Vec<(super::patch::Path, u64)>,
}

/// Дерево коробок после пакета, который не меняет каскада.
pub(super) enum Plan {
    /// Кадр прежний: дерево без правленых коробок (`None`) или с новыми
    /// атрибутами, которых сборка кадра не читает.
    Clean(Option<Edited>),
    /// Дерево с копией только путей к правкам.
    Patched(Vec<Node>),
    /// Copied paths to restyled boxes (`repaint_plan`), with the node ids of
    /// the elements whose cascaded values changed and the batch's damage
    /// (`Damage::Paint`, or `Damage::Layout` if any): the block records are
    /// compared as at a rebuild (`layout::reuse::Store::restyle`). The paths
    /// to every box of those elements, in tree order, address them in both
    /// trees: the restyle does not change the tree's shape.
    Restyled(Edited, Vec<u64>, Vec<(super::patch::Path, u64)>, Damage),
}

impl Document {
    /// Опубликовать ревизию `key` по плану; пакет уже записан в исходный DOM,
    /// соответствие исходных узлов узлам коробок не меняется.
    pub(super) fn commit(
        &mut self,
        plan: Plan,
        key: u64,
        revision: &crate::budget::RevisionBudget,
        #[cfg(feature = "engine-bench")] timings: crate::document::BuildTimings,
    ) {
        crate::paint_path::note_plan(match &plan {
            Plan::Clean(_) => &crate::paint_path::PLAN_CLEAN,
            Plan::Patched(_) => &crate::paint_path::PLAN_PATCHED,
            Plan::Restyled(..) => &crate::paint_path::PLAN_RESTYLED,
        });
        match plan {
            Plan::Clean(nodes) => {
                if let Some(edited) = nodes {
                    self.publish_kept_nodes(edited, &[]);
                    self.tree = crate::document::scope::next_tree();
                }
                self.keep_frame(
                    key,
                    revision,
                    #[cfg(feature = "engine-bench")]
                    timings,
                );
            }
            // Only values the scene layer takes changed: they are written
            // into it, and the recorded frame (`Slot`) replays with them.
            Plan::Restyled(edited, restyled, paths, Damage::Paint)
                if self.write_paint_values(&edited.nodes, &paths) =>
            {
                self.reuse.restyle(&self.nodes, &edited.nodes, &restyled);
                self.publish_kept_nodes(edited, &paths);
                self.keep_frame(
                    key,
                    revision,
                    #[cfg(feature = "engine-bench")]
                    timings,
                );
            }
            Plan::Patched(nodes) => {
                // DevTools `why`: the patched boxes are laid out again.
                let n = nodes.len() as u64;
                kamin_style::journal::rebuild(Layout, 0, n, "text_patch", || {
                    format!("{n} boxes with edited text")
                });
                let next = self.adopted(
                    nodes,
                    None,
                    key,
                    revision,
                    #[cfg(feature = "engine-bench")]
                    timings,
                );
                self.replace_with(next);
            }
            Plan::Restyled(edited, restyled, _, damage) => {
                // DevTools `why`: the next frame is built; its boxes are
                // counted where the restyle reboxed or relaid them, so this
                // record names the cause and counts no node again.
                let why = if damage == Damage::Paint {
                    "no_layer"
                } else {
                    "new_frame"
                };
                let n = restyled.len();
                kamin_style::journal::rebuild(Build, 0, 0, why, || {
                    format!("{damage:?} restyle of {n} boxes")
                });
                let next = self.adopted(
                    edited.nodes,
                    Some(&restyled),
                    key,
                    revision,
                    #[cfg(feature = "engine-bench")]
                    timings,
                );
                self.replace_with(next);
            }
        }
    }

    fn publish_kept_nodes(&mut self, edited: Edited, styles: &[(super::patch::Path, u64)]) {
        // Paths came from this revision's index; the retained topology is identical.
        let index = self.boxes();
        let unique = |id| index.as_ref().is_some_and(|index| index.unique(id));
        let mut boxes = crate::document::boxes::BoxTree::edit(&self.state.boxes);
        for (path, _) in edited.attrs.iter().chain(styles) {
            boxes.rebind_path(&edited.nodes, path, unique);
        }
        self.nodes = Rc::new(edited.nodes);
    }

    /// Ревизия `key` с прежним кадром, состоянием и фактами раскладки.
    fn keep_frame(
        &mut self,
        key: u64,
        revision: &crate::budget::RevisionBudget,
        #[cfg(feature = "engine-bench")] timings: crate::document::BuildTimings,
    ) {
        let base = self.state.values.images.borrow().base().cloned();
        self.state
            .values
            .admit_revision(revision.clone(), base.as_ref());
        self.key = key;
        self.last_failure = None;
        #[cfg(feature = "engine-bench")]
        {
            self.timings = timings;
        }
    }

    /// Write the paint values the restyle of the boxes at `paths` changed
    /// from the current tree to `nodes` into the scene layer of the last
    /// recorded frame; `false`, with nothing written, when there is no such
    /// layer or a change is not a layer write (`layer_write`).
    fn write_paint_values(&self, nodes: &[Node], paths: &[(super::patch::Path, u64)]) -> bool {
        let _timer = crate::paint_path::Timer::start();
        let (Some(layer), true) = (self.reuse.scene_layer(), self.frame_recorded()) else {
            // A frame replays only from a settled record of this tree.
            crate::paint_path::add(&crate::paint_path::REFUSED_NO_LAYER, 1);
            self.note_no_layer();
            return false;
        };
        let own = |e: &crate::dom::Element, boxed: bool| {
            styled::requested_painter(&self.state, e, boxed, bound_contract())
        };
        // A box under a block the frame skipped: any block on its path.
        let unseen = |path: &super::patch::Path| {
            self.reuse.skipped_any()
                && super::patch::chain(&self.nodes, path)
                    .iter()
                    .any(|e| self.reuse.unpainted(e.node_id))
        };
        // A box whose runs showed no pixel of the layer's frame.
        let off = |id: u64| {
            self.reuse.owner_layer(id).is_some_and(|l| {
                // Lifted draws may use a scroller-local coordinate space. Record
                // their own paint now rather than defer it using root coordinates.
                l.content().id() == layer.content().id() && self.reuse.off_screen(&l, id)
            })
        };
        // A box the layer cannot record, wholly off the screen (`offscreen`).
        let boxes = self.state.boxes.borrow();
        let waits = |kind,
                     path: &super::patch::Path,
                     a: &crate::dom::Element,
                     b: &crate::dom::Element| {
            super::offscreen::waits(kind, &self.reuse, &boxes, &layer, (&self.nodes, path), a, b)
        };
        let mut frames = Vec::new();
        // A new text decoration goes into the kept paragraph of the text.
        let decorations = |node, inner: &[u64], text: &crate::style::computed::ResetTextBox| {
            self.reuse
                .restyle_decorations(node, inner, text, self.state.values())
        };
        let Some(taken) = super::layer_write::write_paint_values(
            &self.nodes,
            nodes,
            paths,
            |id| self.reuse.owner_layer(id),
            own,
            |e| styled::requested_group_paint(&self.state, e, bound_contract()),
            unseen,
            off,
            waits,
            decorations,
            &mut frames,
        ) else {
            return false;
        };
        drop(boxes);
        self.reuse.queue_repaints(taken.records);
        self.reuse.queue_decor_repaints(taken.decor);
        self.reuse.defer_repaints(taken.deferred);
        self.reuse.defer_frames(frames);
        true
    }
}
