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
    let mut row = pane::tree::line(
        id.clone(),
        pane::tree::strip(panel_key),
        depth,
        Selected::of(selected, tree.selected.len()),
        p,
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
    // `onClick` оригинала, а не mouse-down: начало драга не должно
    // раскрывать папку и открывать файл — в браузере после драга `click`
    // не приходит, gpui гасит pending-click так же
    {
        let cb_dir = on_toggle.clone();
        let cb_file = on_open_file.clone();
        let sel_cb = on_select.clone();
        let path_for_click = path.clone();
        let is_dir = e.is_dir;
        row = row.on_click(move |ev: &gpui::ClickEvent, _, _| {
            let m = ev.modifiers();
            sel_cb(path_for_click.clone(), m.control, m.shift);
            // Ctrl/Shift — только выделение, без раскрытия и открытия
            // (`FileTreeView.tsx:184`)
            if m.control || m.shift {
                return;
            }
            if is_dir {
                cb_dir(path_for_click.clone());
            } else {
                cb_file(path_for_click.clone());
            }
        });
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
