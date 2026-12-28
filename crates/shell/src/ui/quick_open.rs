//! Quick Open (Ctrl+P, QuickOpen 1:1): нечёткий поиск файла проекта
//! (kamin:index:findFile). Backdrop rgba(0,0,0,.35), бокс сверху
//! (pt 12vh, w min640), инпут (border-bottom) + список (name + path справа).
//! Enter/клик → открыть файл (OpenFile + files-режим). Esc/бэкдроп закрывают.

use crate::file_names::{base_name as basename, dir_name as dirname};
use gpui::prelude::*;
use gpui::{AnyElement, Entity, px};
use gpui_component::input::InputState;
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::host_link::ShellEvent;
use crate::ui::pick_row::{Place, name_and_place, pick_row};
use crate::ui::row_reveal::RowReveal;
use crate::ui::search_panel::{self, SearchPanel};

pub(crate) const MAX_ROWS: usize = 50;

/// Хит поиска файла (rel/abs).
#[derive(Clone, PartialEq, serde::Deserialize)]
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
    let at = Place {
        list: "qo",
        index: row_index,
        active: first,
        reveal,
    };
    pick_row(at, &h.abs, tx, p, move |tx| {
        let _ = tx.try_send(ShellEvent::ActivateQuickHit(generation, row_index));
    })
    .items_baseline()
    .gap(px(m::SPACE_2))
    .bg(base)
    .children(name_and_place(
        basename(&h.rel),
        dirname(&h.rel),
        [name_color, path_color],
    ))
    .into_any_element()
}

/// Рендер Quick Open. `input` — Entity<InputState> (в root.rs).
// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn quick_open(
    results: &[FileHit],
    active: usize,
    generation: u64,
    light: bool,
    // What an empty list says.
    none: Option<&'static str>,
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
