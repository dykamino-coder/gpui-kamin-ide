//! Содержимое строки contributed-дерева: шеврон, чекбокс, иконка, метка.

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::ctree::nodes::{checkbox, node_icon};
use crate::ui::ctree::types::TreeNodeDto;
use crate::ui::pane::tree;
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

#[allow(clippy::too_many_arguments)]
pub(crate) fn row_body(
    row: gpui::Stateful<gpui::Div>,
    node: &TreeNodeDto,
    view: &str,
    expandable: bool,
    expanded: bool,
    selected: bool,
    row_group: SharedString,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let mut row = row;
    row = row.child(tree::lead(tree::Lead::of(expandable, expanded), p));
    if let Some(state) = node.checkbox {
        // currentColor строки: у выделенной — text-primary
        let cb_color = if selected {
            rgba(p.text_primary)
        } else {
            rgba(p.text_secondary)
        };
        row = row.child(checkbox(
            view,
            node,
            state,
            cb_color,
            row_group.clone(),
            rgba(p.text_primary),
            rgba(p.accent_primary),
            tx,
        ));
    }
    row = row
        .child(node_icon(node, expanded, p))
        .child(tree::name(node.label.clone(), row_group, None, p))
        .when_some(node.description.clone(), |d, desc| {
            // инлайн-стиль оригинала: opacity .55, ml 6, 0.85em
            d.child(
                div()
                    .opacity(0.55)
                    .text_size(px(m::FS_SECONDARY))
                    .child(SharedString::from(desc)),
            )
        });
    row
}
