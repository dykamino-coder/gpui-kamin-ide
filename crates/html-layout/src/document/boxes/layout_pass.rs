//! Validate candidates before atomically replacing the accepted box-slot publication.

use super::BoxTree;
use crate::layout::retained::pass::{BoxFragment, LayoutInputs, LayoutPass, PassFragments};
use gpui::AcceptedLayout;
use std::rc::Rc;
#[cfg(test)]
mod tests;

impl BoxTree {
    /// Reuse only the pass for these owner epochs and external inputs.
    pub fn layout_pass(&self, inputs: &LayoutInputs) -> Option<Rc<LayoutPass>> {
        let pass = &self.slot(self.first)?.pass.as_ref()?.pass;
        (pass.inputs == *inputs && pass.owners == self.layout_root_keys()).then(|| pass.clone())
    }

    /// All validation precedes mutation. A rejected candidate leaves every old slot intact.
    /// RefCell's exclusive tree edit makes replacement indivisible to geometry readers.
    pub fn publish_layout_pass(
        &mut self,
        owners: Vec<super::LayoutOwnerKey>,
        inputs: LayoutInputs,
        geometry: AcceptedLayout,
        mut fragments: Vec<BoxFragment>,
    ) -> Option<Rc<LayoutPass>> {
        if owners.is_empty()
            || owners != self.layout_root_keys()
            || fragments
                .iter()
                .any(|f| self.get(f.owner).is_none() || geometry.bounds(f.geometry).is_none())
        {
            return None;
        }
        fragments.sort_by_key(|f| (f.owner.slot, f.owner.generation, f.number));
        let pass = Rc::new(LayoutPass {
            owners,
            inputs,
            geometry,
            fragments,
        });
        let ids: Vec<_> = self.iter().map(|(id, _)| id).collect();
        for id in ids {
            if let Some(slot) = self
                .arena
                .record_mut(id)
                .and_then(|r| r.layout_slot.as_deref_mut())
            {
                slot.pass = None;
            }
        }
        for owner in &pass.owners {
            self.slot_mut(owner.owner)
                .expect("validated root owner")
                .pass = Some(PassFragments {
                pass: pass.clone(),
                range: 0..0,
            });
        }
        let mut start = 0;
        while start < pass.fragments.len() {
            let owner = pass.fragments[start].owner;
            let end = start
                + pass.fragments[start..]
                    .iter()
                    .take_while(|f| f.owner == owner)
                    .count();
            self.slot_mut(owner).expect("validated fragment owner").pass = Some(PassFragments {
                pass: pass.clone(),
                range: start..end,
            });
            start = end;
        }
        Some(pass)
    }

    /// Accepted geometry of the DOM node, synchronously and without a frame.
    pub fn node_geometry(&self, node: u64) -> Vec<gpui::Bounds<gpui::Pixels>> {
        let boxes = self
            .box_of(node)
            .and_then(|id| self.slot(id))
            .and_then(|slot| slot.pass.as_ref())
            .map_or_else(Vec::new, PassFragments::geometry);
        if !boxes.is_empty() {
            return boxes;
        }
        let Some(pass) = self.slot(self.first).and_then(|slot| slot.pass.as_ref()) else {
            return Vec::new();
        };
        let mut fragments = Vec::new();
        pass.pass.geometry.visit_outputs(|identity, value| {
            if let Some(text) = crate::layout::fragment::flow::FlowOutputs::text(value) {
                for (index, (source, bounds)) in text.inline.iter().enumerate() {
                    let mut id = self.box_of(*source);
                    while let Some(owner) = id.and_then(|id| self.get(id)) {
                        if owner.source == node {
                            fragments.push((
                                (identity.owner, identity.fragment, identity.local, index),
                                *bounds,
                            ));
                            break;
                        }
                        id = owner.parent.is_some().then_some(owner.parent);
                    }
                }
            }
        });
        fragments.sort_by_key(|(key, _)| *key);
        fragments.into_iter().map(|(_, bounds)| bounds).collect()
    }
}
