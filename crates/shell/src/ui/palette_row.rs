//! Строка палитры команд.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::palette_filter::CommandItem;
use crate::ui::pick_row::{Place, pick_row};
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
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
    let at = Place {
        list: "palette",
        index: row_index,
        active,
        reveal,
    };
    pick_row(at, &c.id, tx, p, move |tx| {
        let _ = tx.try_send(ShellEvent::RunCommand(id.clone()));
    })
    .items_baseline()
    .justify_between()
    .gap(px(m::SPACE_3))
    .w_full()
    .px(px(m::SPACE_3))
    .py(px(m::SPACE_2))
    .rounded(px(m::RADIUS_SM))
    .bg(base)
    .text_size(px(m::FS_MD))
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
    )
    .into_any_element()
}
