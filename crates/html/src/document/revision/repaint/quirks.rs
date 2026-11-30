//! The targets of a restyle in a quirks document that the quirks postfixes
//! of a full build reach (`dom::finish_document`): a box written in place
//! would take the probe's value without them, so it is rebuilt instead,
//! with copies of its ancestors' boxes, which give the postfixes their
//! context (`restyle_probe::finish_boxes`). Other targets take the plan as
//! in a standard document.

use crate::style::computed::Computed;
use crate::style::values::value::Len;

/// Why the restyle of `target` from `old` to `new` reaches a quirks postfix,
/// if the document is in quirks mode (`quirks`) and it does.
pub(super) fn reach(
    quirks: bool,
    target: &markup5ever_rcdom::Handle,
    old: &Computed,
    new: &Computed,
) -> Option<&'static str> {
    if !quirks {
        return None;
    }
    let tag = super::super::adopt::tag_of(target);
    // Quirks Mode §3.12: a table whose colour is the quirks sheet's
    // `initial` takes the colour of `body`.
    let initial = |s: &Computed| s.reset_cascade.color_initial;
    if tag == "table" && (initial(old) || initial(new)) {
        return Some("quirks table colour");
    }
    // ... and a change of `body`'s colour reaches every such table.
    if tag == "body" && old.inh.ui.color != new.inh.ui.color {
        return Some("quirks body colour");
    }
    // §3.5: a percentage height resolves against the nearest ancestor with
    // a given height through `auto` blocks; a changed height is the base
    // of its descendants' percentages.
    let height = |s: &Computed| s.reset_box_layout.height;
    let percent = |s: &Computed| matches!(height(s), Some(Len::Pct(_)));
    if percent(old) || percent(new) || height(old) != height(new) {
        return Some("quirks percentage height");
    }
    None
}
