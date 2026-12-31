//! The file panel's "⋯" Panel options menu: Files / Web mode and the eye that
//! hides the file block. It is the Tools picker of the other panels in the
//! block's header: same popover, header eye and rows. Hiding goes through the
//! Layout flags, the one hide mechanism of every panel.

use gpui::AnyElement;
use gpui::prelude::*;
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::{Activate, centre};
use crate::ui::pane::{self, Face};
use crate::ui::popover::menu::Menu;
use crate::ui::popover::place::Place;
use crate::ui::tool_picker_items::PICKER_W;

/// Probe region of the "⋯" button: the menu anchors to its rect.
pub(crate) const ANCHOR: &str = "picker-anchor-file";

/// The rows: (id, icon, label, file panel mode).
const ROWS: [(&str, &str, &str, &str); 2] = [
    ("fpm-files", "folder-open", "Files", "files"),
    ("fpm-web", "globe", "Web", "web"),
];

/// "⋯" in the file panel header, next to Files | Web. A click opens the menu,
/// a click while it is open closes it.
pub(crate) fn file_panel_dots(open: bool, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let tx = tx.clone();
    let look = if open { Face::On } else { Face::Plain };
    let btn = pane::face("file-panel-dots", "ellipsis", pane::BUTTON, look, p)
        .relative()
        .child(crate::probe::registry::probe_area(ANCHOR))
        .tooltip(crate::ui::tooltip::tooltip("Panel options"))
        .on_press(move |_, _| {
            let (x, y) = centre(ANCHOR);
            let _ = tx.try_send(if open {
                ShellEvent::CloseToolPicker
            } else {
                ShellEvent::OpenFilePanelMenu(x, y)
            });
        });
    crate::ui::focus_ring::focusable(btn, "file-panel-dots", m::RADIUS_SM, rgba(p.accent_primary))
        .into_any_element()
}

pub(crate) fn file_panel_menu(mode: &str, x: f32, y: f32, tx: &Sender<ShellEvent>) -> AnyElement {
    let list = Menu::new("file-panel-menu");
    let eye = crate::ui::picker_hide::hide_file_panel_button(tx, list.p);
    let mut rows = vec![list.heading("Panel").child(eye).into_any_element()];
    let web = mode == "web";
    for (id, icon, label, mode) in ROWS {
        let tx = tx.clone();
        let row = list.item(id, label).icon(icon);
        rows.push(row.checked((mode == "web") == web).click(move |_, _| {
            let _ = tx.try_send(ShellEvent::Ed(EdEvent::SetFileMode(mode)));
            let _ = tx.try_send(ShellEvent::CloseToolPicker);
        }));
    }
    let place = Place::below(ANCHOR, [x, y, 0.0, 0.0]);
    list.sheet(place, PICKER_W, rows).into_any_element()
}
