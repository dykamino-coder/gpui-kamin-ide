//! Таб терминала в тулбаре: заголовок, активность, закрытие.

use crate::colors::rgba;
use crate::events::TermEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::ui_icon;
use crate::ui::pane;
use gpui::prelude::*;
use gpui::{SharedString, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

/// The tabs of the terminals.
pub(crate) fn strip() -> crate::ui::motion::glide::Strip {
    pane::tab_strip("term-tabs")
}

pub(crate) fn term_tab<E: gpui::ParentElement>(
    tabs: E,
    i: usize,
    t: &crate::term::TermSession,
    active: usize,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> E {
    let is_active = i == active;
    let id = t.id;
    let key = SharedString::from(format!("term-tab-{id}"));
    let send = |event: TermEvent| {
        let tx = tx.clone();
        move |cx: &mut gpui::App| {
            cx.stop_propagation();
            let _ = tx.try_send(ShellEvent::Term(event.clone()));
        }
    };
    let (select, close) = (
        send(TermEvent::TermSelect(id)),
        send(TermEvent::TermClose(id)),
    );
    // The shell has ended
    let (icon, ink) = match t.exit {
        Some(_) => ("circle-slash", p.accent_red),
        None if is_active => ("terminal", p.text_primary),
        None => ("terminal", p.text_muted),
    };
    let close_key = SharedString::from(format!("term-tabx-{id}"));
    let focused = crate::ui::focus_ring::focused_id().as_deref() == Some(close_key.as_ref());
    tabs.child(
        pane::tab(key.clone(), strip(), is_active, p)
            .focus_ring(&key, m::RADIUS_SM, rgba(p.accent_primary))
            .on_press(move |_, cx| select(cx))
            .child(ui_icon(icon, 14.0).text_color(rgba(ink)))
            .child(
                div()
                    .max_w(px(160.0))
                    .overflow_hidden()
                    .child(pane::label(t.title(), key.clone(), is_active, p).truncate()),
            )
            .child(
                pane::close(close_key.clone(), key, is_active, focused, p)
                    .focus_ring(&close_key, 5.0, rgba(p.accent_primary))
                    .tooltip(crate::ui::tooltip::tooltip("Close"))
                    .on_press(move |_, cx| close(cx)),
            ),
    )
}
