//! A run of atoms of the host: `FlowRow` cuts its lines by the exclusions.

use crate::dom::{Element, Node};
use crate::hooks::IntoHooked;
use crate::layout::float::float_atom::band_atom;
use crate::layout::fragment::types::{FlowChild, FlowRow};
use crate::layout::options::RenderOpts;
use crate::style::computed::BoxStyle;
use gpui::AnyElement;

pub(super) fn atom_row(
    run: &Element,
    inherited: &BoxStyle,
    opts: &RenderOpts,
    vertical: bool,
    avail: f32,
) -> AnyElement {
    let atoms: Vec<FlowChild> = run
        .children
        .iter()
        .filter_map(|n| match n {
            Node::Element(a) => band_atom(a, inherited, opts),
            Node::Text(_) => None,
        })
        .collect();
    let shapes = run
        .style
        .used()
        .reset_shapes
        .flow_shapes
        .clone()
        .unwrap_or_else(|| std::sync::Arc::new((Vec::new(), Vec::new())));
    let row = FlowRow::new(atoms, shapes, inherited.wm().rtl());
    if !vertical {
        return row.hooked();
    }
    // Vertical host: the atoms stack along the physical vertical (the
    // inline axis) within the window's inline size, lines advancing from
    // block-start — the right edge, or the left one in `vertical-lr`.
    let row = row.vertical_rl().inline_limit(avail);
    let row = if inherited.wm().block_rl() {
        row
    } else {
        row.block_lr()
    };
    let row = if inherited.wm().sideways_lr() {
        row.inline_up()
    } else {
        row
    };
    row.hooked()
}
