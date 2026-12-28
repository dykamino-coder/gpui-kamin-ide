//! Quick Open (Ctrl+P, QuickOpen 1:1): нечёткий поиск файла по индексу
//! воркспейса (kamin:index:findFile). Backdrop rgba(0,0,0,.35), бокс сверху
//! (pt 12vh, w min640), инпут (border-bottom) + список (name + path справа).
//! Enter/клик → открыть файл (OpenFile + files-режим). Esc/бэкдроп закрывают.

use crate::file_names::{base_name as basename, dir_name as dirname};
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, SharedString, div, px};
use gpui_component::input::InputState;
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::host_link::ShellEvent;
use crate::ui::row_reveal::RowReveal;
use crate::ui::search_panel::{self, SearchPanel};

pub(crate) const MAX_ROWS: usize = 50;

/// Хит поиска файла (rel/abs).
#[derive(Clone, PartialEq)]
pub struct FileHit {
    pub rel: String,
    pub abs: String,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn hit_row(
    h: &FileHit,
    row_index: usize,
    generation: u64,
    first: bool,
    light: bool,
    reveal: &RowReveal,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let [base, name_color, path_color] = search_panel::row_colors(first, light, p);
    let tx = tx.clone();
    // Строку можно открыть как из поля поиска, так и отдельным Tab-стопом.
    div()
        .id(SharedString::from(format!("qo-{}", h.abs)))
        .focus_ring(&format!("qo-{}", h.abs), 4.0, rgba(p.accent_primary))
        .relative()
        .when(first, |row| row.child(reveal.marker()))
        .flex()
        .items_baseline()
        .gap(px(m::SPACE_2))
        .px(px(14.0))
        .py(px(6.0))
        .bg(base)
        .cursor_pointer()
        .on_mouse_move({
            let tx = tx.clone();
            move |_, _, _| {
                // `onMouseEnter` оригинала: подсвечена ровно ОДНА строка —
                // наведение ПЕРЕНОСИТ активную, а не красит вторую поверх
                let _ = tx.try_send(ShellEvent::OverlayRowHover("qo", row_index));
            }
        })
        .on_press(move |_, _| {
            let _ = tx.try_send(ShellEvent::ActivateQuickHit(generation, row_index));
        })
        .child(
            div()
                .flex_shrink_0()
                .text_size(px(m::FS_SM))
                .font_weight(gpui::FontWeight::MEDIUM)
                .text_color(name_color)
                .child(basename(&h.rel)),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .text_ellipsis()
                .whitespace_nowrap()
                .text_size(px(m::FS_XS))
                .text_color(path_color)
                .text_right()
                .child(dirname(&h.rel)),
        )
        .into_any_element()
}

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Рендер Quick Open. `input` — Entity<InputState> (в root.rs).
pub fn quick_open(
    results: &[FileHit],
    active: usize,
    generation: u64,
    light: bool,
    // Текст запроса: пустой не показывает «No matches»
    query: &str,
    reveal: &RowReveal,
    input: &Entity<InputState>,
    viewport_w: f32,
    viewport_h: f32,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let accept = results
        .get(active)
        .map(|_| vec![ShellEvent::ActivateQuickHit(generation, active)])
        .unwrap_or_default();

    let rows = results.iter().take(MAX_ROWS).enumerate();
    let rows = rows.map(|(i, h)| hit_row(h, i, generation, i == active, light, reveal, tx, p));
    let none = (!query.trim().is_empty()).then_some("No matches");
    SearchPanel {
        name: "ov-quickopen",
        width: 640.0,
        height: search_panel::list_height(viewport_h) + 42.0,
        top: 0.12,
        close: ShellEvent::CloseQuickOpen,
        accept,
        input,
        viewport: [viewport_w, viewport_h],
        tx,
        p,
    }
    .around([search_panel::list(
        rows.collect(),
        none,
        viewport_h,
        reveal,
        p,
    )])
}

#[cfg(test)]
mod tests {
    #[test]
    fn displayed_file_labels_accept_windows_paths() {
        for (path, directory) in [
            (r"src\окно\main.rs", "src/окно"),
            (r"C:\repo/src\окно\main.rs", "C:/repo/src/окно"),
            ("src/окно/main.rs", "src/окно"),
            ("main.rs", ""),
        ] {
            assert_eq!(super::basename(path), "main.rs", "{path}");
            assert_eq!(super::dirname(path), directory, "{path}");
        }
    }
}
