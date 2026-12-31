//! Дерево файлов (FileTreeView 1:1 по метрикам оригинала): ленивые листинги
//! per-dir (kamin:fs:listDir), раскрытие по клику, индент depth*12+8,
//! chevron для папок. Используется файловой панелью И right-top картой.

pub use crate::ui::file_tree::drag::DraggedFile;
pub use crate::ui::file_tree::model::{
    Deco, DirEntry, TreeRow, TreeState, join, row_index, same_path, tree_rows, visible_order,
};

use crate::ui::file_tree::header::tree_header;
use crate::ui::file_tree::rows::note_row;

use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use gpui_component::scroll::ScrollableElement as _;
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::probe::registry::probe_area;
use crate::ui::pane::tree::PAD_X;

/// Дерево воркспейса: FileTreeHeader (title + тулбар) + скролл-тело с
/// корневой папкой ОТДЕЛЬНОЙ разворачиваемой строкой (depth 0) и вложенными.
/// `panel_key` различает id элементов между панелями.
#[allow(clippy::too_many_arguments)]
pub fn file_tree(
    workspace: Option<&str>,
    store: &gpui::Entity<TreeState>,
    lines: std::rc::Rc<[TreeRow]>,
    cx: &gpui::App,
    // `treeAllCollapsed` — глиф/лейбл кнопки Collapse ↔ Expand
    all_collapsed: bool,
    // Активный файл редактора есть → Locate доступен
    has_editor_file: bool,
    p: &'static Palette,
    panel_key: &'static str,
    // The tree has its panel for itself
    alone: bool,
    on_toggle: impl Fn(String) + Clone + 'static,
    on_open_file: impl Fn(String) + Clone + 'static,
    on_menu: impl Fn(String, bool, f32, f32) + Clone + 'static,
    on_refresh: impl Fn() + 'static,
    on_collapse_all: impl Fn() + 'static,
    on_locate: impl Fn() + 'static,
    on_select: impl Fn(String, bool, bool) + Clone + 'static,
) -> AnyElement {
    let tree = store.read(cx);
    // FileTreeHeader рисуется ВСЕГДА, в том числе в пустом состоянии:
    // титул «PROJECT», кнопки disabled (`FileTreeHeader.tsx:22-76`).
    let header = tree_header(
        alone,
        workspace,
        all_collapsed,
        has_editor_file,
        p,
        on_locate,
        on_collapse_all,
        on_refresh,
    );
    let Some(root) = workspace else {
        return div()
            .id(panel_key)
            .size_full()
            .flex()
            .flex_col()
            .child(header)
            .child(div().flex_1().min_h(px(0.)).child(crate::ui::pane::empty(
                "folder-open",
                "This session has no folder",
                Some("Pick a session in Projects, or start one with a folder."),
                p,
            )))
            .child(probe_area(panel_key))
            .into_any_element();
    };

    // Имя корневой папки — для её строки и иконки
    let title = root
        .replace('\\', "/")
        .rsplit('/')
        .next()
        .unwrap_or(root)
        .to_string();

    let selected_paths: std::sync::Arc<[String]> = tree.selected.iter().cloned().collect();
    crate::probe::registry::record_tree_selection(selected_paths.clone(), tree.anchor.clone());
    let root_menu = {
        let cb = on_menu.clone();
        let root = root.to_string();
        move |ev: &gpui::MouseDownEvent, _: &mut gpui::Window, _: &mut gpui::App| {
            let (x, y) = (f32::from(ev.position.x), f32::from(ev.position.y));
            cb(root.clone(), true, x, y);
        }
    };
    let list = gpui::uniform_list(panel_key, lines.len(), {
        let (store, root) = (store.clone(), root.to_string());
        move |range, _, cx| {
            let tree = store.read(cx);
            crate::web::rows_built(range.len() as u32);
            let line = |at: usize| match &lines[at] {
                TreeRow::Root => crate::ui::file_tree::root_row::root_row(
                    &root,
                    &title,
                    tree.expanded.contains(&root),
                    tree,
                    p,
                    &on_toggle,
                    &on_menu,
                    &on_select,
                    panel_key,
                ),
                TreeRow::Note { text, depth } => note_row(text, *depth, p),
                TreeRow::Entry {
                    entry,
                    path,
                    depth,
                    first_of_kind,
                } => crate::ui::file_tree::row::row_of(
                    entry,
                    path,
                    tree,
                    &selected_paths,
                    *depth as f32,
                    at == 1,
                    *first_of_kind,
                    p,
                    &on_toggle,
                    &on_open_file,
                    &on_menu,
                    &on_select,
                    panel_key,
                ),
            };
            range.map(line).collect::<Vec<_>>()
        }
    })
    .size_full()
    .pt(px(6.0))
    .pb(px(m::SPACE_3))
    .px(px(PAD_X))
    .track_scroll(&tree.scroll);
    let scroll_body = div()
        .relative()
        .flex_1()
        .min_h(px(0.))
        // RMB по ПУСТОЙ области тела открывает меню корня (строки гасят
        // событие своим обработчиком) — `FileTreeView.tsx:61-66`
        .on_mouse_down(gpui::MouseButton::Right, root_menu)
        .child(probe_area(panel_key))
        .child(crate::ui::pane::tree::strip(panel_key).ground())
        .child(list)
        .child(crate::ui::pane::tree::strip(panel_key).layer())
        .child(
            // Зазор бар↔правая кромка панели (бар прилипал к краю — юзер).
            div()
                .absolute()
                .inset_0()
                .right(px(3.0))
                .vertical_scrollbar(&tree.scroll),
        );

    div()
        .relative()
        // `.root { flex: 1 }` (`FileTreeView.module.css:1-6`). ЗАМЕНА на
        // `flex_1` здесь ЛОМАЕТ раскладку: родитель дерева не flex-колонка с
        // ограниченной высотой, и тело вытягивается по контенту (замер:
        // 2293 px против 833 у колонки). `size_full` даёт тот же результат,
        // что `flex: 1` у оригинала, потому что высоту задаёт родитель
        .size_full()
        .flex()
        .flex_col()
        .min_w(px(0.))
        .min_h(px(0.))
        // Поэлементный кроп parity/shots.py
        .child(probe_area("file-tree"))
        .child(header)
        .child(scroll_body)
        .into_any_element()
}
