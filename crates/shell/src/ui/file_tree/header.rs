//! Шапка дерева файлов: имя панели и кнопки.

use crate::probe::registry::probe_area;
use crate::ui::pane::{self, BUTTON, Face};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_theme::Palette;

/// Кнопки блокируются ровно как в оригинале: Locate — без воркспейса или без
/// открытого файла, Collapse/Refresh — без воркспейса. Collapse — ТУМБЛЕР: глиф
/// и подпись меняются по `treeAllCollapsed`. `alone`: the tree has its panel for
/// itself.
#[allow(clippy::too_many_arguments)]
pub(crate) fn tree_header(
    alone: bool,
    workspace: Option<&str>,
    all_collapsed: bool,
    has_editor_file: bool,
    p: &Palette,
    on_locate: impl Fn() + 'static,
    on_collapse_all: impl Fn() + 'static,
    on_refresh: impl Fn() + 'static,
) -> AnyElement {
    let root = workspace.is_some();
    let (fold, fold_tip) = if all_collapsed {
        ("chevrons-up-down", "Expand all folders")
    } else {
        ("chevrons-down-up", "Collapse all folders")
    };
    let title = pane::title("Explorer", p).id("file-tree-title");
    pane::tool_head(alone, p)
        .relative()
        .child(probe_area("file-tree-header"))
        .child(match workspace {
            Some(root) => title.tooltip(crate::ui::tooltip::tooltip(root.to_string())),
            None => title,
        })
        .child(
            div()
                .flex()
                .flex_shrink_0()
                .gap(px(2.0))
                .child(pane::button(
                    "tree-locate",
                    "circle-dot",
                    "Show the open file",
                    BUTTON,
                    Face::of(root && has_editor_file),
                    p,
                    move |_| on_locate(),
                ))
                .child(pane::button(
                    "tree-collapse",
                    fold,
                    fold_tip,
                    BUTTON,
                    Face::of(root),
                    p,
                    move |_| on_collapse_all(),
                ))
                .child(pane::button(
                    "tree-refresh",
                    "rotate-cw",
                    "Refresh",
                    BUTTON,
                    Face::of(root),
                    p,
                    move |_| on_refresh(),
                )),
        )
        .into_any_element()
}
