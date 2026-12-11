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
