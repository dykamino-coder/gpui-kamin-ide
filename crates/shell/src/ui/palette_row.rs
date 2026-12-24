//! Строка палитры команд.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::palette_filter::CommandItem;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) fn command_row(
    c: &CommandItem,
    row_index: usize,
    active: bool,
    reveal: &crate::ui::row_reveal::RowReveal,
    tx: &smol::channel::Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let base = if active {
        tint(rgba(p.accent_primary), 0.12)
    } else {
        gpui::transparent_black().into()
    };
    let tx = tx.clone();
    let id = c.id.clone();
    // `.title { flex: 1 }` — ни `nowrap`, ни `text-overflow` у оригинала нет,
    // длинный заголовок ПЕРЕНОСИТСЯ
    let mut title_row = div().flex().min_w(px(0.)).flex_1();
    if let Some(cat) = &c.category {
        title_row = title_row.child(
            div()
                .flex_shrink_0()
                .text_color(rgba(p.text_muted))
                .font_weight(gpui::FontWeight::MEDIUM)
                .child(format!("{cat}: ")),
        );
    }
    title_row = title_row.child(
        div()
            .min_w(px(0.))
            .text_color(rgba(p.text_primary))
            .child(c.title.clone()),
    );
    let row_id = format!("cmd-{}", c.id);
    let row = div()
        .id(SharedString::from(row_id.clone()))
        .relative()
        .when(active, |row| row.child(reveal.marker()))
        .flex()
        .items_baseline()
        .justify_between()
        .gap(px(m::SPACE_3))
        .w_full()
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .bg(base)
        .text_size(px(m::FS_MD))
        .cursor_pointer()
        // One highlight for the mouse and the arrows, as in the other pickers.
        .on_mouse_move({
            let tx = tx.clone();
            move |_, _, _| {
                let _ = tx.try_send(ShellEvent::OverlayRowHover("palette", row_index));
            }
        })
        .on_press(move |_, cx| {
            cx.stop_propagation();
            let _ = tx.try_send(ShellEvent::RunCommand(id.clone()));
        })
        .child(title_row)
        .child(
            // `.id` НЕ помечен `flex-shrink: 0` — при длинном заголовке
            // сжимается он, а не строка
            div()
                .min_w(px(0.))
                .font_family("JetBrains Mono")
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_muted))
                .child(c.id.clone()),
        );
    // Строки палитры оригинала — `<button>`, значит таб-стопы с
    // `button:focus-visible` (`theme/global.css:38-43`)
    crate::ui::focus_ring::focusable(row, &row_id, m::RADIUS_SM, rgba(p.accent_primary))
        .into_any_element()
}
