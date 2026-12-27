//! Перетаскивание файла: полезная нагрузка и призрак под курсором.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use std::sync::Arc;

/// Внутренний drag файла из дерева (drop: редактор=открыть, терминал=путь).
pub struct DraggedFile {
    /// `dragPaths()` (`file-selection.ts:67`): тащат выделенную строку из
    /// набора >1 — едет ВЕСЬ набор, иначе только сама строка.
    pub paths: Arc<[String]>,
}

impl DraggedFile {
    pub(super) fn for_row(path: &str, selected: bool, selection: &Arc<[String]>) -> Self {
        let paths = if selected && selection.len() > 1 {
            selection.clone()
        } else {
            Arc::from([path.to_owned()])
        };
        Self { paths }
    }
}
/// Папка `dest` принимает бросок: свои файлы переносит, внешние копирует.
/// Подсветка цели — `.dropTarget` (`FileTreeView.module.css:97-102`): accent
/// 22 % + рамка accent. Отказ от «в саму себя» — в обработчике.
pub(super) fn drop_target(
    row: gpui::Stateful<gpui::Div>,
    dest: &str,
    accent: gpui::Rgba,
) -> gpui::Stateful<gpui::Div> {
    let lit = move |style: gpui::StyleRefinement| {
        let fill = gpui::Rgba { a: 0.22, ..accent };
        style.bg(fill).border_color(accent)
    };
    let send = |dest: &str, paths: Vec<String>, copy: bool| {
        if let Some(tx) = crate::host_link::event_tx() {
            let dest = dest.to_owned();
            let drop = crate::events::EdEvent::FsDropMove { dest, paths, copy };
            let _ = tx.try_send(crate::events::ShellEvent::Ed(drop));
        }
    };
    let (moved, copied) = (dest.to_owned(), dest.to_owned());
    row.drag_over::<DraggedFile>(move |style, _, _, _| lit(style))
        .drag_over::<gpui::ExternalPaths>(move |style, _, _, _| lit(style))
        .on_drop(move |file: &DraggedFile, _, _| send(&moved, file.paths.to_vec(), false))
        .on_drop(move |files: &gpui::ExternalPaths, _, _| {
            let paths = files.paths().iter().map(|p| p.display().to_string());
            send(&copied, paths.collect(), true);
        })
}
/// Ghost перетаскиваемого файла: пилюля с именем у курсора.
pub struct FileDragGhost {
    pub(crate) name: String,
}

impl gpui::Render for FileDragGhost {
    fn render(&mut self, _: &mut gpui::Window, _: &mut gpui::Context<Self>) -> impl IntoElement {
        let p = kamin_theme::current_palette();
        div()
            .px(px(m::SPACE_2))
            .py(px(2.0))
            .rounded(px(m::RADIUS_SM))
            .bg(rgba(p.bg_surface))
            .border_1()
            .border_color({
                let mut c = rgba(p.text_primary);
                c.a = 0.15;
                c
            })
            .text_size(px(m::FS_XS))
            .text_color(rgba(p.text_primary))
            .child(self.name.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::{Arc, DraggedFile};
    use crate::ui::file_tree::model::{DirEntry, TreeState};

    #[test]
    fn a_folder_is_known_before_it_is_opened() {
        let entry = |name: &str, is_dir| DirEntry {
            name: name.into(),
            is_dir,
            linked: false,
        };
        let mut tree = TreeState::default();
        tree.cache.insert(
            r"C:\proj".into(),
            vec![entry("src", true), entry("a.txt", false)],
        );
        tree.cache.insert(r"D:\".into(), vec![entry("data", true)]);
        assert!(tree.is_dir(r"C:\proj"));
        assert!(tree.is_dir("c:/proj/SRC"));
        assert!(tree.is_dir(r"D:\data"));
        assert!(!tree.is_dir(r"C:\proj\a.txt"));
        assert!(!tree.is_dir(r"C:\proj\gone"));
    }

    #[test]
    fn selected_rows_share_the_ordered_drag_snapshot() {
        let selection = Arc::from([String::from("a"), String::from("b")]);
        for path in ["A", "b"] {
            let drag = DraggedFile::for_row(path, true, &selection);
            assert!(Arc::ptr_eq(&drag.paths, &selection));
        }
        let outside = DraggedFile::for_row("c", false, &selection);
        assert_eq!(outside.paths.as_ref(), ["c"]);
        let single = Arc::from([String::from("a")]);
        assert_eq!(
            DraggedFile::for_row("A", true, &single).paths.as_ref(),
            ["A"]
        );
    }
}
