//! The file panel's "⋯" Panel options menu: Files / Web mode and the eye that
//! hides the panel. It is the Tools picker of the other panels in the file
//! panel's header: same popover, header eye and rows. Hiding goes through the
//! Layout "file" flag, the one hide mechanism of every panel.

use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

use crate::colors::{rgba, tint};
use crate::host::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::picker_parts::{CHECK, PICKER_W};
use crate::ui::tool_picker::MARGIN;

/// Probe region of the "⋯" button: the menu anchors to its rect.
pub(crate) const ANCHOR: &str = "picker-anchor-file";
const FILES: &str = "\u{eaf0}";
const GLOBE: &str = "\u{eb01}";
const DOTS: &str = "\u{ea7c}";

/// The rows: (id, glyph, label, file panel mode).
const ROWS: [(&str, &str, &str, &str); 2] = [
    ("fpm-files", FILES, "Files", "files"),
    ("fpm-web", GLOBE, "Web", "web"),
];

/// "⋯" in the file panel header, next to Files | Web. A click opens the menu,
/// a click while it is open closes it.
pub(crate) fn file_panel_dots(open: bool, tx: &Sender<ShellEvent>, p: &Palette) -> AnyElement {
    let tx = tx.clone();
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let fg = rgba(p.text_primary);
    let btn = div()
        .id("file-panel-dots")
        .relative()
        .child(crate::probe::registry::probe_area(ANCHOR))
        .w(px(24.0))
        .h(px(24.0))
        .flex()
        .flex_shrink_0()
        .items_center()
        .justify_center()
        .rounded(px(m::RADIUS_MD))
        .text_color(rgba(p.text_muted))
        .cursor_pointer()
        .tooltip(crate::ui::tooltip::tooltip("Panel options"))
        .when(open, |d| d.bg(hover_bg).text_color(fg))
        .hover(move |s| s.bg(hover_bg).text_color(fg))
        .on_mouse_down(
            gpui::MouseButton::Left,
            move |e: &gpui::MouseDownEvent, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(if open {
                    ShellEvent::CloseToolPicker
                } else {
                    ShellEvent::OpenFilePanelMenu(f32::from(e.position.x), f32::from(e.position.y))
                });
            },
        )
        .child(crate::ui::icon::codicon(DOTS, 16.0));
    crate::ui::focus_ring::focusable(btn, "file-panel-dots", m::RADIUS_MD, rgba(p.accent_primary))
        .into_any_element()
}

/// Menu geometry from its content, the same sums as the Tools picker:
/// header ≈ 31.9, a codicon row = py 8×2 + max(16, FS_SM·1.169), gap 1.
fn menu_height() -> f32 {
    let row = m::SPACE_2 * 2.0 + 16.0_f32.max(m::FS_SM * 1.169);
    31.9 + row * ROWS.len() as f32 + (ROWS.len() - 1) as f32
}

/// Top-left of the menu: under the anchor, centred on it, flipped above when
/// there is no room below; before the first measure, at the click point.
pub(crate) fn menu_origin(
    anchor: Option<[f32; 4]>,
    click: (f32, f32),
    menu_w: f32,
    menu_h: f32,
    vw: f32,
    vh: f32,
) -> (f32, f32) {
    match anchor {
        Some([ax, ay, aw, ah]) => {
            let below = ay + ah + 6.0;
            let above = ay - 6.0 - menu_h;
            let top = if below + menu_h > vh - MARGIN && above >= MARGIN {
                above
            } else {
                below
            };
            (
                crate::ui::popover::placement::axis(
                    ax + aw / 2.0 - menu_w / 2.0,
                    menu_w,
                    vw,
                    MARGIN,
                ),
                top,
            )
        }
        None => (
            crate::ui::popover::placement::axis(click.0, menu_w, vw, MARGIN),
            crate::ui::popover::placement::axis(click.1 + 6.0, menu_h, vh, MARGIN),
        ),
    }
}

pub(crate) fn file_panel_menu(
    mode: &str,
    x: f32,
    y: f32,
    tx: &Sender<ShellEvent>,
    vw: f32,
    vh: f32,
    p: &Palette,
) -> AnyElement {
    let (left, top) = menu_origin(
        crate::probe::registry::bounds_of(ANCHOR),
        (x, y),
        PICKER_W,
        menu_height(),
        vw,
        vh,
    );
    let mut col = div()
        .id("file-panel-menu")
        .occlude()
        .absolute()
        .left(px(left))
        .top(px(top))
        .min_w(px(PICKER_W))
        .flex()
        .flex_col()
        .gap(px(1.0))
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.text_primary), 0.06))
        .shadow(crate::overlay::dropdown_shadow())
        .child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .px(px(m::SPACE_3))
                .py(px(m::SPACE_1))
                .text_size(px(m::FS_XS))
                .letter_spacing(px(m::FS_XS * 0.04))
                .text_color(rgba(p.text_muted))
                .child("PANEL")
                .child(crate::ui::picker_hide::hide_file_panel_button(tx, p)),
        );
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let web = mode == "web";
    for (id, glyph, label, row_mode) in ROWS {
        let active = (row_mode == "web") == web;
        let tx = tx.clone();
        let row = div()
            .id(id)
            .flex()
            .items_center()
            .gap(px(m::SPACE_2))
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .rounded(px(m::RADIUS_SM))
            .text_size(px(m::FS_SM))
            .text_color(rgba(p.text_primary))
            .cursor_pointer()
            .hover(move |s| s.bg(hover_bg))
            .on_click(move |_, _, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ShellEvent::Ed(EdEvent::SetFileMode(row_mode)));
                let _ = tx.try_send(ShellEvent::CloseToolPicker);
            })
            .child(crate::ui::icon::codicon(glyph, 16.0))
            .child(div().flex_1().child(label))
            .when(active, |row| {
                row.child(crate::ui::icon::codicon(CHECK, 16.0))
            });
        col = col.child(crate::ui::focus_ring::focusable(
            row,
            id,
            m::RADIUS_SM,
            rgba(p.accent_primary),
        ));
    }
    col.into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_menu_opens_under_its_button_and_stays_on_screen() {
        // Centred under the button.
        let (x, y) = menu_origin(
            Some([500.0, 40.0, 24.0, 24.0]),
            (0.0, 0.0),
            220.0,
            100.0,
            1600.0,
            900.0,
        );
        assert_eq!((x, y), (512.0 - 110.0, 70.0));
        // At the right edge it is clamped inside the window.
        let (x, _) = menu_origin(
            Some([1580.0, 40.0, 24.0, 24.0]),
            (0.0, 0.0),
            220.0,
            100.0,
            1600.0,
            900.0,
        );
        assert_eq!(x, 1600.0 - 220.0 - MARGIN);
        // No room below: it opens above.
        let (_, y) = menu_origin(
            Some([500.0, 850.0, 24.0, 24.0]),
            (0.0, 0.0),
            220.0,
            100.0,
            1600.0,
            900.0,
        );
        assert_eq!(y, 850.0 - 6.0 - 100.0);
        // Before the first measure it opens at the click.
        assert_eq!(
            menu_origin(None, (300.0, 50.0), 220.0, 100.0, 1600.0, 900.0),
            (300.0, 56.0)
        );
    }
}
