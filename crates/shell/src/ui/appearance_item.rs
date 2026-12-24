//! Строка выбора темы: общая активация и видимый фокус.
use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::{activate::Activate, focus_ring::FocusRing};
use gpui::{AnyElement, SharedString, div, prelude::*, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
pub(super) fn item(
    id: SharedString,
    glyph: &'static str,
    label: SharedString,
    on: bool,
    ev: Option<ShellEvent>,
    tx: Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let enabled = ev.is_some();
    let hover_bg = tint(rgba(p.text_primary), 0.10);
    let mut row = div()
        .id(id.clone())
        .flex_shrink_0()
        .flex()
        .items_center()
        .gap(px(m::SPACE_2))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_primary))
        .child(
            div()
                .w(px(16.0))
                .flex_shrink_0()
                .flex()
                .justify_center()
                .child(
                    crate::ui::icon::fa(glyph, 12.0)
                        .text_color(rgba(p.text_primary))
                        .into_any_element(),
                ),
        )
        .child(
            div()
                .flex_1()
                .min_w(px(0.))
                .overflow_hidden()
                .text_ellipsis()
                .whitespace_nowrap()
                .child(label),
        );
    // .picked: постоянный accent-фон 16% (hover его не перебивает)
    if on {
        row = row.bg(tint(rgba(p.accent_primary), 0.16));
    }
    if let Some(ev) = ev {
        row = row
            .cursor_pointer()
            .when(!on, |r| r.hover(move |s| s.bg(hover_bg)))
            .on_press(move |_, cx| {
                cx.stop_propagation();
                let _ = tx.try_send(ev.clone());
            });
    }
    // Галка всегда в вёрстке (visibility) — ширина колонок стабильна
    row = row.child(
        div()
            .w(px(12.0))
            .flex_shrink_0()
            .flex()
            .justify_center()
            .child(
                // .itemTick — fa-check (не codicon)
                crate::ui::icon::fa("\u{f00c}", 10.0)
                    .text_color(rgba(p.accent_primary))
                    .when(!on, |c| c.invisible()),
            ),
    );
    if enabled {
        row.focus_ring(id.as_ref(), m::RADIUS_SM, rgba(p.accent_primary))
            .into_any_element()
    } else {
        row.into_any_element()
    }
}
