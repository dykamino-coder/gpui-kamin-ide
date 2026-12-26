//! Ведущая часть чипа сессии: точка состояния, кнопка пина, спиннер.

use crate::colors::{rgba, tint};
use crate::host_link::ShellEvent;
use crate::ui::session_tabs::Tx;
use crate::ui::sessions::glyphs::FA_THUMBTACK;
use crate::ui::sessions::status_dot::waits_for_person;
use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, px};
use kamin_metrics as m;
use kamin_model::Session;
use kamin_theme::Palette;

pub(crate) fn leading(
    s: &Session,
    p: &Palette,
    tab_color: gpui::Rgba,
    dot_color: gpui::Rgba,
    switching: bool,
    group: &SharedString,
    tx: &Tx,
) -> AnyElement {
    let pin_color = if s.pinned {
        tab_color
    } else {
        rgba(p.text_secondary)
    };
    let pin_hb = tint(tab_color, 0.16);
    let pin_tip = if s.pinned {
        "Unpin session"
    } else {
        "Pin session"
    };
    // A waiting chat shows its mark in place of a fixed pin too: the pin comes
    // back under the pointer, as on any other tab.
    let waits = waits_for_person(s);
    let (dot_color, dot_size) = if waits {
        (rgba(p.accent_orange), 6.0)
    } else {
        (dot_color, 4.0)
    };
    let pin_shown = s.pinned && !waits;
    let pin_id = s.id.clone();
    let pinned = s.pinned;
    let pin_tx = tx.clone();
    div()
        .relative()
        .size_full()
        .flex()
        .items_center()
        .justify_center()
        .child({
            // `.switching .dot` — «дышит» 1→0.25→1 за 1s; анимируется
            // ТОЛЬКО точка, пин остаётся в слоте
            let dot = div()
                .w(px(dot_size))
                .h(px(dot_size))
                .rounded_full()
                .bg(dot_color)
                .when(pin_shown, |d| d.invisible())
                .group_hover(group.clone(), |st| st.invisible());
            // Под RDP «дыхание» точки гонит кадры по сети — статичная точка.
            // Мигание 1 → 0.25 раз в полсекунды по общему такту `anim_tick`:
            // два кадра окна в секунду вместо кадра на каждую развёртку.
            if switching && !crate::win_integration::reduce_motion() {
                crate::web::diag_why::tick("animation/chip-leading");
                let dim = crate::ui::anim_tick::step(500) % 2 == 1;
                dot.opacity(if dim { 0.25 } else { 1.0 }).into_any_element()
            } else {
                dot.into_any_element()
            }
        })
        .child(
            div()
                .id(SharedString::from(format!("lead-pin-{}", s.id)))
                .absolute()
                .inset_0()
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(m::RADIUS_XS))
                .text_color(pin_color)
                .cursor_pointer()
                .when(!pin_shown, |d| {
                    d.invisible().group_hover(group.clone(), |st| st.visible())
                })
                .hover(move |st| st.bg(pin_hb))
                .tooltip(crate::ui::tooltip::tooltip(pin_tip))
                .on_mouse_down(gpui::MouseButton::Left, move |_, _, cx| {
                    cx.stop_propagation();
                    let _ =
                        pin_tx.try_send(ShellEvent::LocalSessionPinned(pin_id.clone(), !pinned));
                    let id = pin_id.clone();
                    let _ = pin_tx.try_send(ShellEvent::HostRpc(
                        "kamin:sessions:setPinned",
                        vec![serde_json::json!(id), serde_json::json!(!pinned)],
                        None,
                    ));
                })
                .child(crate::ui::icon::fa(FA_THUMBTACK, 10.0)),
        )
        .into_any_element()
}
