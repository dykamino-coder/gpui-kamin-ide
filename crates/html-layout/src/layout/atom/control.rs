//! A form control as an atom: in the line, by its insets or at its static position.

use crate::dom::Element;
use crate::layout::build_contracts::Effect;
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::AnyElement;

/// The control `e` built from its MERGED style: its own still has unresolved
/// font units (`width: 3ch`) and nothing inherited. Its transform is applied
/// here, as it has no wrapper to carry it (transform-input-001..019).
/// `None` when `e` is not a form control.
pub(super) fn control_atom(
    e: &Element,
    merged: &BoxStyle,
    inherited: &BoxStyle,
    opts: &RenderOpts,
) -> Option<AnyElement> {
    let build = &opts.cx.contracts.build;
    let own = BoxStyle::shared(e.style.used());
    let transform = Effect::transform(&own, inherited, opts.cx.frame());
    Some(build.effects(build.control(e, merged, opts)?, transform))
}
