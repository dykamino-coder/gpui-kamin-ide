//! Validate candidates before atomically replacing the accepted box-slot publication.

use super::BoxTree;
use crate::layout::retained::capture::Candidate;
use crate::layout::retained::pass::{LayoutInputs, LayoutPass, PassFragments};
use std::rc::Rc;
mod labels;
#[cfg(test)]
mod tests;

impl BoxTree {
    /// Explain a rejected candidate before any accepted slot is changed.
    pub fn layout_publication_error(
        &self,
        candidate: &Candidate,
        nodes: &[crate::dom::Node],
    ) -> Option<String> {
        let present: std::collections::HashSet<_> = candidate.geometry.owners().collect();
        candidate
            .required
            .iter()
            .find(|owner| !present.contains(owner))
            .map(|owner| {
                let source = self
                    .get(*owner)
                    .map(|record| (record.source, &record.origin));
                let mut pending = vec![nodes];
                let mut element = None;
                let sources: Vec<_> = std::iter::once(*owner)
                    .chain(self.ancestors(*owner))
                    .filter_map(|id| self.get(id).map(|record| record.source))
                    .collect();
                let mut context = Vec::new();
                while let Some(nodes) = pending.pop() {
                    for node in nodes {
                        if let crate::dom::Node::Element(e) = node {
                            if Some(e.node_id) == source.map(|s| s.0) {
                                element = Some((&e.tag, &e.attrs));
                            }
                            if let Some(depth) = sources.iter().position(|id| *id == e.node_id) {
                                context.push((depth, format!(
                                    "{} {:?} layout={:?} text={:?} writing={:?} selection={:?} children={:?}", e.tag, e.attrs,
                                    e.style.used().reset_box_layout,
                                    e.style.used().inh.text_flow,
                                    e.style.used().inh.writing,
                                    e.style.used().tree.selection,
                                    (depth == 0).then(|| e.children.iter().filter_map(|n| match n {
                                        crate::dom::Node::Element(c) => Some(format!("{} {:?}", c.tag, c.style.used().reset_box_layout)),
                                        _ => None,
                                    }).collect::<Vec<_>>())
                                )));
                            }
                            pending.push(&e.children);
                        }
                    }
                }
                context.sort_by_key(|(depth, _)| *depth);
                format!(
                    "required box has no physical fragment: {owner:?}; source {source:?}; element {element:?}; ancestors {context:?}"
                )
            })
    }
    /// Reuse only the pass for these owner epochs and external inputs.
    pub fn layout_pass(&self, inputs: &LayoutInputs) -> Option<Rc<LayoutPass>> {
        let pass = &self.slot(self.first)?.pass.as_ref()?.pass;
        (pass.inputs == *inputs && pass.revision == self.geometry_revision).then(|| pass.clone())
    }

    /// All validation precedes mutation. A rejected candidate leaves every old slot intact.
    /// RefCell's exclusive tree edit makes replacement indivisible to geometry readers.
    pub fn publish_layout_pass(
        &mut self,
        owners: Vec<super::LayoutOwnerKey>,
        inputs: LayoutInputs,
        candidate: Candidate,
    ) -> Option<Rc<LayoutPass>> {
        let Candidate {
            geometry,
            mut fragments,
            required,
            lines,
            ink,
        } = candidate;
        let present: std::collections::HashSet<_> = geometry.owners().collect();
        if owners.is_empty()
            || !geometry.well_formed()
            || owners != self.layout_root_keys()
            || required.iter().any(|owner| !present.contains(owner))
            || geometry.owners().any(|owner| self.get(owner).is_none())
            || lines.iter().any(|line| {
                line.range.start > line.range.end || geometry.bounds(line.geometry).is_none()
            })
            || ink.iter().any(|id| geometry.bounds(*id).is_none())
            || fragments
                .iter()
                .any(|f| self.get(f.owner).is_none() || geometry.bounds(f.geometry).is_none())
        {
            return None;
        }
        fragments.sort_by_key(|f| (f.owner.slot, f.owner.generation, f.number));
        let pass = Rc::new(LayoutPass {
            revision: self.geometry_revision,
            owners,
            inputs,
            geometry,
            fragments,
            lines,
            ink,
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
        self.box_of(node)
            .and_then(|id| self.slot(id))
            .and_then(|slot| slot.pass.as_ref())
            .map_or_else(Vec::new, PassFragments::geometry)
    }

    /// The obligation is derived from input boxes, before consulting any produced output.
    pub fn layout_manifest(&self, nodes: &[crate::dom::Node]) -> Vec<crate::dom::BoxId> {
        use crate::{dom::Node, style::computed::Display};
        let mut required = Vec::new();
        let mut first = self.first;
        if let Some(root) = self.get(first)
            && root.origin == super::source::Source::Root
        {
            required.push(first);
            first = root.first;
        }
        let mut pending = vec![(nodes, first)];
        while let Some((nodes, mut id)) = pending.pop() {
            for node in nodes {
                let Node::Element(element) = node else {
                    continue;
                };
                let Some(record) = self.get(id) else { continue };
                let current = id;
                id = record.next;
                let display = element.style.used().reset_box_layout.display;
                if display == Some(Display::None) {
                    continue;
                }
                if display != Some(Display::Contents) {
                    required.push(current);
                }
                if !crate::layout::box_kind::replaced_tag(element) {
                    pending.push((&element.children, record.first));
                }
            }
        }
        required
    }
}
