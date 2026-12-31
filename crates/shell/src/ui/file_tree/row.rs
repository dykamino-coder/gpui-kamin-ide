//! Одна строка дерева файлов: иконка, метка, состояния, перетаскивание.

use crate::colors::rgba;
use crate::probe::registry::probe_area;
use crate::ui::file_tree::drag::{DraggedFile, FileDragGhost, drop_target};
use crate::ui::file_tree::model::{DirEntry, TreeState, same_path};
use crate::ui::file_tree::row_content as content;
use crate::ui::pane::{
    self,
    tree::{Lead, Selected},
};

use gpui::prelude::*;
use gpui::{AnyElement, SharedString, px};
use kamin_theme::Palette;

/// Одна строка дерева. `topmost` — первая под корнем, `first_of_kind` — первая
/// папка или первый файл уровня: их снимает probe.
#[allow(clippy::too_many_arguments)]
pub(crate) fn row_of(
    e: &DirEntry,
    path: &str,
    tree: &TreeState,
    selected_paths: &std::sync::Arc<[String]>,
    depth: f32,
    topmost: bool,
    first_of_kind: bool,
    p: &Palette,
    on_toggle: &(impl Fn(String) + Clone + 'static),
    on_open_file: &(impl Fn(String) + Clone + 'static),
    on_menu: &(impl Fn(String, bool, f32, f32) + Clone + 'static),
    on_select: &(impl Fn(String, bool, bool) + Clone + 'static),
    panel_key: &'static str,
) -> AnyElement {
    let path = path.to_string();
    let expanded = e.is_dir && tree.expanded.contains(&path);
    let selected = tree.selected.iter().any(|s| same_path(s, &path));
    let id = SharedString::from(format!("{panel_key}:{path}"));
    let toggle = on_toggle.clone();
    let open = on_open_file.clone();
    let is_dir = e.is_dir;
    let mut row = pane::tree::line(
        id.clone(),
        pane::tree::strip(panel_key),
        depth,
        Selected::of(selected, tree.selected.len()),
        p,
        select_then_open(path.clone(), on_select.clone(), move |path| {
            if is_dir { toggle(path) } else { open(path) }
        }),
    )
    // Поэлементный кроп: регион у ПЕРВОЙ строки корневого уровня
    .when(topmost, |r| r.child(probe_area("file-tree-row")))
    // Папка и файл — РАЗНЫЕ элементы: метим первую и первый отдельно
    .when(first_of_kind, |r| {
        r.child(probe_area(if e.is_dir {
            "file-tree-folder-row"
        } else {
            "file-tree-file-row"
        }))
    });
    if e.is_dir {
        row = drop_target(row, &path, rgba(p.accent_primary));
    }
    // Внутренний drag: `draggable={depth > 0}` — тащатся и файлы, и папки
    {
        let name = e.name.clone();
        // `dragPaths(path)`: строка внутри мультивыбора тащит весь набор
        let drag = DraggedFile::for_row(&path, selected, selected_paths);
        let ghost_extra = drag.paths.len().saturating_sub(1);
        row = row.on_drag(drag, move |_, _, _, cx| {
            let name = if ghost_extra > 0 {
                format!("{name} +{ghost_extra}")
            } else {
                name.clone()
            };
            cx.new(|_| FileDragGhost { name })
        });
    }
    // RMB → контекст-меню узла (New/Cut/Copy/Paste/Rename/Delete/CopyPath)
    row = crate::ui::file_tree::row_menu::with_menu(row, &path, e.is_dir, on_menu);
    let lead = if e.is_dir && tree.loading.contains(&path) {
        Lead::Loading(SharedString::from(format!("spin:{id}")))
    } else {
        Lead::of(e.is_dir, expanded)
    };
    let picture = if e.is_dir {
        crate::icon_theme::folder_img(&e.name, expanded, false, p)
    } else {
        crate::icon_theme::file_img(&e.name, p)
    };
    let deco = tree.deco.get(&path).and_then(|d| d.as_ref());
    row = row
        .child(pane::tree::lead(lead, p))
        .child(picture.flex_shrink_0().size(px(pane::tree::ICON)))
        .child(content::label(&e.name, &path, deco, id.clone(), p))
        .children(content::badge(deco, id, p));
    // `.flash` — `treeFlash 0.9s ease-out 1`: accent 40 % → transparent
    let row = match &tree.flash {
        Some((fp, seq)) if *fp == path => row.child(super::flash::flash("tree-flash", *seq, p)),
        _ => row,
    };
    crate::ui::focus_ring::focusable(
        row,
        &format!("frow:{path}"),
        pane::tree::RADIUS,
        rgba(p.accent_primary),
    )
    .into_any_element()
}

/// Root and descendants extend the selection with Ctrl or Shift. Only an
/// ordinary click goes on to toggle a folder or open a file.
pub(super) fn select_then_open(
    path: String,
    select: impl Fn(String, bool, bool) + 'static,
    open: impl Fn(String) + 'static,
) -> impl Fn(gpui::Modifiers) {
    move |keys| {
        select(path.clone(), keys.control, keys.shift);
        if !keys.control && !keys.shift {
            open(path.clone());
        }
    }
}
