//! Строка корня дерева файлов: имя воркспейса, раскрытие, меню.

use crate::colors::rgba;
use crate::ui::file_tree::drag::drop_target;
use crate::ui::file_tree::model::{TreeState, same_path};
use crate::ui::file_tree::row_content as content;
use crate::ui::pane::{
    self,
    tree::{Lead, Selected},
};
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, px};
use kamin_theme::Palette;

#[allow(clippy::too_many_arguments)]
pub(crate) fn root_row(
    root: &str,
    title: &str,
    root_expanded: bool,
    tree: &TreeState,
    p: &Palette,
    on_toggle: &(impl Fn(String) + Clone + 'static),
    on_menu: &(impl Fn(String, bool, f32, f32) + Clone + 'static),
    on_select: &(impl Fn(String, bool, bool) + Clone + 'static),
    panel_key: &'static str,
) -> AnyElement {
    let selected = tree.selected.iter().any(|x| same_path(x, root));
    let id = SharedString::from(format!("{panel_key}:root"));
    // Корень — обычный `FolderNode`: декорация, подсказка и бейдж у него те же
    let deco = tree.deco.get(root).and_then(|d| d.as_ref());
    let lead = if tree.loading.contains(root) {
        Lead::Loading(SharedString::from(format!("spin:{panel_key}:root")))
    } else {
        Lead::of(true, root_expanded)
    };
    let row = pane::tree::line(
        id.clone(),
        pane::tree::strip(panel_key),
        0.0,
        Selected::of(selected, tree.selected.len()),
        p,
        super::row::select_then_open(root.to_string(), on_select.clone(), on_toggle.clone()),
    );
    let row = super::row_menu::with_menu(row, root, true, on_menu)
        .child(pane::tree::lead(lead, p))
        .child(
            crate::icon_theme::folder_img(title, root_expanded, true, p)
                .flex_shrink_0()
                .size(px(pane::tree::ICON)),
        )
        .child(content::label(title, root, deco, id.clone(), p))
        .children(content::badge(deco, id, p));
    // `.dropTarget` корня: в оригинале его получает ЛЮБАЯ папка, включая
    // depth 0 (`FileTreeView.tsx:175`)
    let row = drop_target(row, root, rgba(p.accent_primary));
    // `.flash` у корня: он такой же `FolderNode`, Locate по нему тоже
    // подсвечивает строку
    let row = match &tree.flash {
        Some((fp, seq)) if same_path(fp, root) => {
            row.child(super::flash::flash("tree-flash-root", *seq, p))
        }
        _ => row,
    };
    crate::ui::focus_ring::focusable(
        row,
        &format!("frow:{root}"),
        pane::tree::RADIUS,
        rgba(p.accent_primary),
    )
    .into_any_element()
}
