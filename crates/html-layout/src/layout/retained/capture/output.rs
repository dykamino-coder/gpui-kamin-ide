//! Seal final physical results; temporary GPUI answers never enter the publication.

use super::LayoutCapture;
use crate::{
    document::boxes::BoxTree,
    dom::BoxId,
    layout::retained::{
        pass::{BoxFragment, LineFragment},
        physical::{AddressBuilder, PhysicalFragments},
    },
};
use gpui::{AcceptedLayout, Bounds, Pixels};
use std::{
    collections::{HashMap, HashSet},
    rc::Rc,
};
mod missing;

pub struct Candidate {
    pub(crate) geometry: PhysicalFragments,
    pub(crate) fragments: Vec<BoxFragment>,
    pub(crate) required: Vec<BoxId>,
    pub(crate) lines: Vec<LineFragment>,
    pub(crate) ink: Vec<super::super::physical::FragmentId>,
}

enum Kind {
    Box,
    Line(std::ops::Range<usize>),
    Ink,
}

struct Part {
    owner: BoxId,
    path: Rc<Vec<u64>>,
    local: u32,
    bounds: Bounds<Pixels>,
    kind: Kind,
}

impl LayoutCapture {
    pub fn finish(
        &self,
        tree: &BoxTree,
        outputs: AcceptedLayout,
        required: Vec<BoxId>,
        nodes: &[crate::dom::Node],
    ) -> Result<Candidate, String> {
        let captured = self.0.borrow();
        let mut parts = Vec::new();
        for (&(owner, number), probe) in &captured.nodes {
            let Some(bounds) = probe.bounds else { continue };
            let path = captured
                .paths
                .get(&(owner, number))
                .cloned()
                .unwrap_or_default();
            let Some(bounds) = super::cuts::slice(bounds, &path, &captured.cuts) else {
                continue;
            };
            parts.push(Part {
                owner,
                path,
                local: 0,
                bounds,
                kind: Kind::Box,
            });
        }
        let mut text = Vec::new();
        outputs.visit_outputs(|identity, output| {
            if let Some(output) = crate::layout::fragment::flow::FlowOutputs::text(output) {
                output.publication_event("visited: accepted physical output", identity.owner);
                let owner = BoxId {
                    slot: identity.owner as u32,
                    generation: (identity.owner >> 32) as u32,
                };
                let path = captured
                    .paths
                    .get(&(owner, identity.fragment))
                    .cloned()
                    .unwrap_or_default();
                for (index, &(owner, bounds)) in output.inline.iter().enumerate() {
                    if tree.get(owner).is_some() {
                        text.push((
                            identity.owner,
                            path.clone(),
                            identity.local,
                            index,
                            owner,
                            bounds,
                            Kind::Box,
                        ));
                    }
                }
                for (index, (range, bounds)) in output.lines.iter().enumerate() {
                    text.push((
                        identity.owner,
                        path.clone(),
                        identity.local,
                        output.inline.len() + index,
                        owner,
                        *bounds,
                        Kind::Line(range.clone()),
                    ));
                }
                if let Some(bounds) = output.ink {
                    text.push((
                        identity.owner,
                        path,
                        identity.local,
                        output.inline.len() + output.lines.len(),
                        owner,
                        bounds,
                        Kind::Ink,
                    ));
                }
            }
        });
        // The inline formatter owns these border boxes. Paint-only wrappers
        // (including empty border overlays) may still use unrotated coordinates.
        let inline_owners: HashSet<_> = text
            .iter()
            .filter(|part| matches!(part.6, Kind::Box))
            .map(|part| part.4)
            .collect();
        parts.retain(|part| !inline_owners.contains(&part.owner));
        text.sort_by(|a, b| (&a.0, &a.1, &a.2, &a.3).cmp(&(&b.0, &b.1, &b.2, &b.3)));
        let mut locals = HashMap::new();
        for (_, path, _, _, owner, bounds, kind) in text {
            let Some(bounds) = super::cuts::slice(bounds, &path, &captured.cuts) else {
                continue;
            };
            let local = locals.entry((owner, path.clone())).or_insert(0u32);
            *local += 1;
            parts.push(Part {
                owner,
                path,
                local: *local,
                bounds,
                kind,
            });
        }
        missing::record(tree, nodes, &captured, &required, &parts, &inline_owners);
        if captured.nodes.values().any(|probe| probe.bounds.is_none()) {
            return Err("registered box has no final layout output; see layout_coverage".into());
        }
        parts.sort_by(|a, b| {
            (
                tree.ancestors(a.owner).count(),
                a.owner.slot,
                &a.path,
                a.local,
            )
                .cmp(&(
                    tree.ancestors(b.owner).count(),
                    b.owner.slot,
                    &b.path,
                    b.local,
                ))
        });
        let mut geometry = PhysicalFragments::default();
        let mut addresses = AddressBuilder::default();
        let mut fragments = Vec::new();
        let mut lines = Vec::new();
        let mut ink = Vec::new();
        let mut parents = HashMap::new();
        let mut numbers = HashMap::new();
        for part in parts {
            let parent = std::iter::once(part.owner)
                .filter(|_| !matches!(part.kind, Kind::Box))
                .chain(tree.ancestors(part.owner))
                .find_map(|owner| {
                    (0..=part.path.len()).rev().find_map(|end| {
                        parents
                            .get(&(owner, Rc::new(part.path[..end].to_vec())))
                            .copied()
                    })
                });
            let offset = part.bounds.origin
                - parent
                    .and_then(|id| geometry.bounds(id))
                    .map_or(gpui::Point::default(), |r| r.origin);
            let number = numbers.entry(part.owner).or_insert(0u32);
            let address = addresses.intern(&mut geometry.addresses, &part.path, part.local);
            let id = geometry
                .push(part.owner, address, part.bounds.size, parent, offset)
                .ok_or("invalid physical placement")?;
            match part.kind {
                Kind::Box => {
                    parents.entry((part.owner, part.path)).or_insert(id);
                    fragments.push(BoxFragment {
                        owner: part.owner,
                        number: *number,
                        geometry: id,
                    });
                    *number += 1;
                }
                Kind::Line(range) => lines.push(LineFragment {
                    geometry: id,
                    range,
                }),
                Kind::Ink => ink.push(id),
            }
        }
        geometry.shrink_to_fit();
        fragments.shrink_to_fit();
        lines.shrink_to_fit();
        ink.shrink_to_fit();
        Ok(Candidate {
            geometry,
            fragments,
            required,
            lines,
            ink,
        })
    }
}
