//! Имя и декорации строки файлового дерева.

use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::file_tree::model::{Deco, deco_color};
use crate::ui::pane::tree;
use gpui::prelude::*;
use gpui::{AnyElement, FontWeight, SharedString, div, px};
use kamin_theme::Palette;

/// Имя узла: цвет декорации, тултип — её подсказка либо полный путь.
pub(crate) fn label(
    name: &str,
    path: &str,
    deco: Option<&Deco>,
    row: SharedString,
    p: &Palette,
) -> gpui::Stateful<gpui::Div> {
    let ink = ink(deco, p);
    let tip = (deco.and_then(|d| d.tooltip.clone())).unwrap_or_else(|| path.to_string());
    tree::name(name.to_string(), row.clone(), ink, p)
        .id(SharedString::from(format!("lbl:{row}")))
        .tooltip(crate::ui::tooltip::tooltip(tip))
}

fn ink(deco: Option<&Deco>, p: &Palette) -> Option<gpui::Rgba> {
    let id = deco.and_then(|d| d.color.as_deref())?;
    Some(rgba(deco_color(id, p)))
}

/// Badge декорации (git: M/U/A…) справа, цветом декорации.
pub(crate) fn badge(deco: Option<&Deco>, row: SharedString, p: &Palette) -> Option<AnyElement> {
    let text = deco.and_then(|d| d.badge.clone())?;
    let bright = rgba(p.text_primary);
    Some(
        div()
            .id(SharedString::from(format!("badge:{row}")))
            .relative()
            .child(probe_area("file-tree-row-badge"))
            .flex_shrink_0()
            .font_family("JetBrains Mono")
            .text_size(px(11.5))
            .font_weight(FontWeight::MEDIUM)
            .when_some(deco.and_then(|d| d.tooltip.clone()), |el, tip| {
                el.tooltip(crate::ui::tooltip::tooltip(tip))
            })
            .map(|badge| match ink(deco, p) {
                Some(ink) => badge.text_color(ink),
                None => badge.group_hover(row, move |s| s.text_color(bright)),
            })
            .child(text)
            .into_any_element(),
    )
}
