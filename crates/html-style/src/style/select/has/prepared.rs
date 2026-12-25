//! Namespace-aware selector preparation and matching.
use super::{HasArg, attach_anchor};

/// Use the sheet-bound AST rather than reparsing prefixes without their namespace map.
pub(super) fn prepared_arg(raw: &str, prepared: &crate::style::css::Prepared) -> Option<HasArg> {
    let list = crate::style::css::split_selector_list(raw);
    if list.len() != prepared.list.len() || list.is_empty() {
        return None;
    }
    let crate::style::css::PseudoKind::Has(id) = prepared.kind else {
        return None;
    };
    let parts = list
        .into_iter()
        .zip(&prepared.list)
        .map(|(raw, sel)| {
            let lead = raw.trim().chars().next().unwrap_or(' ');
            let mut sel = sel.clone();
            attach_anchor(&mut sel, lead);
            (matches!(lead, '+' | '~'), sel)
        })
        .collect();
    Some(HasArg { id, parts })
}
