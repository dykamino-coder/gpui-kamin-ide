//! Diagnose publication completeness at the producer stage, without retained trace storage.

use super::{Kind, Part};
use crate::{dom::BoxId, layout::retained::capture::Captured};
use std::collections::HashSet;

pub(super) fn record(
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
    for owner in required
        .iter()
        .filter(|owner| !present.contains(owner))
        .take(16)
    {
        kamin_style::journal::note("document_layout.missing_fragment", || {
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
            format!(
                "owner={owner:?}; stage={stage}; reason={reason}; identities={identities}; wrapped={wrapped}; intrinsic_requests={intrinsic_requests}; final_requests={final_requests}; registered={}; final_outputs={final_outputs}; inline={inline}; producer={site:?}; inline_route={route:?}",
                probes.len()
            )
        });
    }
}
