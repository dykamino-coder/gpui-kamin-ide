//! Плашка внизу терминала: шелл завершился.

use crate::colors::rgba;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

pub(crate) fn term_exit(
    id: u64,
    code: u32,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> impl IntoElement {
    let tx = tx.clone();
    div()
        .flex()
        .items_center()
        .justify_between()
        .gap(px(m::SPACE_3))
        .flex_shrink_0()
        .mt(px(m::SPACE_2))
        .pt(px(m::SPACE_2))
        .border_t_1()
        .border_color(rgba(p.bg_overlay))
        .font_family(crate::ui::typo::UI_FONT)
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .child(format!("Shell exited with code {code}"))
        .child(
            ds_btn(DsBtn::Secondary, "term-restart", "Restart", p)
                .tooltip(crate::ui::tooltip::tooltip("Enter"))
                .on_press(move |_, _| {
                    let _ = tx.try_send(ShellEvent::Term(TermEvent::TermRestart(id)));
                }),
        )
}
