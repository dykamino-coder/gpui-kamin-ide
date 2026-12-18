//! Diagnose publication completeness at the producer stage, without retained trace storage.

use super::{Kind, Part};
use crate::{dom::BoxId, layout::retained::capture::Captured};
use std::collections::{BTreeMap, HashSet};

pub(super) fn record(
    tree: &crate::document::boxes::BoxTree,
    nodes: &[crate::dom::Node],
    captured: &Captured,
    required: &[BoxId],
    parts: &[Part],
    inline_owners: &HashSet<BoxId>,
) {
    if !kamin_style::journal::enabled() {
        return;
    }
    let present: HashSet<_> = parts
        .iter()
        .filter(|part| matches!(part.kind, Kind::Box))
        .map(|part| part.owner)
        .collect();
    let labels = tree.layout_box_labels(nodes);
    let mut groups: BTreeMap<_, (usize, String)> = BTreeMap::new();
    for owner in required.iter().filter(|owner| !present.contains(owner)) {
        let identities = captured.paths.keys().filter(|key| key.0 == *owner).count();
        let probes: Vec<_> = captured
            .nodes
            .iter()
            .filter(|(key, _)| key.0 == *owner)
            .collect();
        let final_outputs = probes
            .iter()
            .filter(|(_, probe)| probe.bounds.is_some())
            .count();
        let inline = inline_owners.contains(owner);
        let [wrapped, intrinsic_requests, final_requests] = captured.trace.counts(*owner);
        let site = captured.trace.site(*owner);
        let route = captured.trace.route(*owner);
        let inline_stages = captured.trace.inline(*owner);
        let (stage, reason) = if inline {
            (
                "inline_fragmentainer_slice",
                "all inline border boxes discarded by fragmentainer cuts",
            )
        } else if final_outputs > 0 {
            (
                "fragmentainer_slice",
                "all final layout boxes discarded by fragmentainer cuts",
            )
        } else if !probes.is_empty() {
            ("final_layout", "registered layout has no final output")
        } else if identities > 0 {
            (
                "layout_registration",
                "box identity exists but no final layout node registered",
            )
        } else {
            (
                "box_construction",
                "required box never entered a named layout producer",
            )
        };
        let detail = format!(
            "owner={owner:?}; stage={stage}; reason={reason}; identities={identities}; wrapped={wrapped}; intrinsic_requests={intrinsic_requests}; final_requests={final_requests}; registered={}; final_outputs={final_outputs}; inline={inline}; producer={site:?}; inline_route={route:?}",
            probes.len()
        );
        let ancestors: Vec<_> = tree
            .ancestors(*owner)
            .take(6)
            .filter_map(|id| labels.get(&id))
            .collect();
        let detail = format!(
            "{detail}; inline_stages(start,end,closed)={inline_stages:?}; ancestors={ancestors:?}; output_chain={:?}",
            kamin_style::journal::layout_output_chain(
                ((owner.generation as u64) << 32) | owner.slot as u64
            )
        );
        let kind = labels
            .get(owner)
            .map_or("unknown input box", String::as_str);
        let route = format!("{stage}; producer={site:?}; inline_route={route:?}");
        let entry = groups
            .entry((kind.to_owned(), route))
            .or_insert((0, detail));
        entry.0 += 1;
    }
    let missing: usize = groups.values().map(|entry| entry.0).sum();
    kamin_style::journal::layout_coverage(kamin_style::journal::LayoutCoverage {
        required: required.len(),
        missing,
        groups: groups
            .into_iter()
            .map(
                |((kind, route), (count, example))| kamin_style::journal::MissingLayoutGroup {
                    kind,
                    route,
                    count,
                    example,
                },
            )
            .collect(),
    });
}
