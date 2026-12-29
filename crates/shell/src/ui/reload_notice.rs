//! Strip over the editor: the file on disk could not be read again.
//! The text of the tab stays, so the strip explains and offers a retry.

use crate::colors::rgba;
use crate::events::EdEvent;
use crate::host_link::ShellEvent;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use gpui::prelude::*;
use gpui::{div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// `retry` is off while the tab has unsaved text: a reload would replace it.
pub(crate) fn strip(
    reason: String,
    retry: bool,
    path: String,
    p: &Palette,
    tx: &Sender<ShellEvent>,
) -> impl IntoElement {
    let tx = tx.clone();
    div()
        .id("editor-reload-error")
        .flex()
        .items_center()
        .justify_between()
        .gap(px(m::SPACE_3))
        .flex_shrink_0()
        .px(px(m::SPACE_3))
        .pb(px(m::SPACE_2))
        .mb(px(m::SPACE_1))
        .border_b_1()
        .border_color(rgba(p.bg_overlay))
        .font_family(crate::ui::typo::UI_FONT)
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .child(
            div()
                .flex()
                .items_center()
                .gap(px(m::SPACE_2))
                .min_w(px(0.0))
                .child(
                    div()
                        .flex_shrink_0()
                        .size(px(6.0))
                        .rounded_full()
                        .bg(rgba(p.accent_red)),
                )
                .child(
                    div()
                        .min_w(px(0.0))
                        .overflow_hidden()
                        .text_ellipsis()
                        .whitespace_nowrap()
                        .child(reason),
                ),
        )
        .when(retry, |row| {
            row.child(
                ds_btn(DsBtn::Secondary, "editor-reload-retry", "Retry", p).on_mouse_down(
                    gpui::MouseButton::Left,
                    move |_, _, _| {
                        let event = EdEvent::FilesChanged(vec![path.clone()]);
                        let _ = tx.try_send(ShellEvent::Ed(event));
                    },
                ),
            )
        })
}
