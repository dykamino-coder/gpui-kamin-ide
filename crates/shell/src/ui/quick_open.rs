//! Quick Open (Ctrl+P): a file of the project by a part of its name. Enter and a
//! press open it.

use crate::file_names::{base_name as basename, dir_name as dirname};
use crate::host_link::ShellEvent;
use crate::ui::pick_row::{Place, name_and_place, pick_row};
use crate::ui::picker_frame::{self, Picker};
use crate::ui::popover::menu::Menu;
use crate::ui::row_reveal::RowReveal;
use gpui::prelude::*;
use gpui::{AnyElement, Entity, px};
use gpui_component::input::InputState;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) const MAX_ROWS: usize = 50;

/// Хит поиска файла (rel/abs).
#[derive(Clone, PartialEq, serde::Deserialize)]
pub struct FileHit {
    pub rel: String,
    pub abs: String,
}

fn hit_row(at: Place, h: &FileHit, generation: u64, tx: &Sender<ShellEvent>) -> AnyElement {
    let (list, index) = (at.list, at.index);
    let name = basename(&h.rel);
    let icon = crate::icon_theme::file_img(&name, list.p);
    pick_row(at, &h.abs, tx, move |tx| {
        let _ = tx.try_send(ShellEvent::ActivateQuickHit(generation, index));
    })
    .child(icon.flex_shrink_0().size(px(16.0)))
    .children(name_and_place(name, dirname(&h.rel), list))
    .into_any_element()
}

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
pub fn quick_open(
    results: &[FileHit],
    active: usize,
    generation: u64,
    // What an empty list says.
    none: Option<&'static str>,
    reveal: &RowReveal,
    input: &Entity<InputState>,
    viewport_h: f32,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let accept = (results.get(active))
        .map(|_| vec![ShellEvent::ActivateQuickHit(generation, active)])
        .unwrap_or_default();
    let list = Menu::new("qo");
    let rows = results.iter().take(MAX_ROWS).enumerate().map(|(index, h)| {
        let at = Place {
            list,
            index,
            active: index == active,
            reveal,
        };
        hit_row(at, h, generation, tx)
    });
    let most = picker_frame::list_height(viewport_h);
    Picker {
        name: "ov-quickopen",
        width: picker_frame::WIDTH,
        close: ShellEvent::CloseQuickOpen,
        beside: true,
        accept,
        tx,
        p,
    }
    .around([
        picker_frame::field(input, p),
        picker_frame::list(list, rows.collect(), none.map(Into::into), most, reveal),
    ])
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
