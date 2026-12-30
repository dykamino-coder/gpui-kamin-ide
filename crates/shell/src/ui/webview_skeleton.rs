//! Скелет загрузки вебвью-панели и терминальная ошибка загрузки.
//!
//! Визуал скелета = ЕДИНЫЙ брендовый лоадер (`chat_switch_skeleton::
//! waiting_sign`): раньше здесь жил собственный шиммер-скелет строк — светлее
//! фоном, с прямыми углами и без отступов, «какая-то своя особенная загрузка»
//! рядом с брендовой шторкой чата. Теперь загрузка везде выглядит одинаково;
//! от старого остались только подпись ожидания (после трёх секунд — какой
//! ретрай идёт) и карточка ошибки с Retry.

use crate::events::TermEvent;
use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use crate::ui::icon::ui_icon;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::time::Duration;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// `EXPLAIN_AFTER_S` — до трёх секунд подпись не показывается.
const EXPLAIN_AFTER_S: u64 = 3;

fn card(p: &'static Palette) -> gpui::Div {
    super::webview_body::panel_overlay().child(crate::backdrop::panel_ground(p))
}

/// The wait of the page `view`: at first the bare panel, then the sign, and
/// under it, without moving it, why it takes so long.
pub fn skeleton(view: &str, waited: Duration, attempts: u32, p: &'static Palette) -> AnyElement {
    let card = card(p);
    if waited < m::WAIT_QUIET {
        return card.into_any_element();
    }
    let seconds = waited.as_secs();
    let note = (attempts > 0 && seconds >= EXPLAIN_AFTER_S).then(|| {
        let again = if attempts > 1 {
            format!(" · attempt {attempts}")
        } else {
            String::new()
        };
        format!("Waiting for the extension host to open this panel · {seconds}s{again}")
    });
    card.child(crate::ui::chat_switch_skeleton::waiting_sign(view, p))
        .when_some(note, |card, note| {
            card.child(
                div()
                    .absolute()
                    .bottom(px(m::SPACE_3))
                    .w_full()
                    .text_center()
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(p.text_disabled))
                    .child(note),
            )
        })
        .into_any_element()
}
/// Терминальное состояние: бюджет resolve исчерпан.
pub fn load_error(view_id: &str, tx: &Sender<ShellEvent>, p: &'static Palette) -> AnyElement {
    error_card(
        "This panel didn't load",
        "The extension host may still be starting up.",
        ShellEvent::Term(TermEvent::RetryView(view_id.to_string())),
        tx,
        p,
    )
}

/// Ошибка загрузки с повтором — один вид для всех состояний загрузки оболочки.
pub fn error_card(
    title: &'static str,
    hint: &'static str,
    retry: ShellEvent,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    notice_card(
        "triangle-alert",
        title,
        hint,
        Some(("wv-retry", "Retry", retry)),
        tx,
        p,
    )
    .into_any_element()
}

/// Панель без страницы: знак, что случилось, подсказка и кнопка (id, подпись,
/// событие), если человек может что-то сделать.
pub fn notice_card(
    icon: &'static str,
    title: &'static str,
    hint: impl Into<gpui::SharedString>,
    press: Option<(&'static str, &'static str, ShellEvent)>,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> gpui::Div {
    let tx = tx.clone();
    card(p)
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .p(px(m::SPACE_6))
        .text_center()
        .child(ui_icon(icon, 22.0).text_color(rgba(p.accent_yellow)))
        .child(
            div()
                .mt(px(m::SPACE_3))
                .text_size(px(m::FS_TITLE))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgba(p.text_primary))
                .child(title),
        )
        .child(
            div()
                .mt(px(m::SPACE_1))
                .max_w(px(300.0))
                .text_size(px(m::FS_LINE))
                .line_height(px(m::FS_LINE * 1.5))
                .text_color(rgba(p.text_muted))
                .child(hint.into()),
        )
        .when_some(press, |card, (id, label, press)| {
            card.child(
                ds_btn(DsBtn::Secondary, id, "", p)
                    .relative()
                    .mt(px(m::SPACE_4))
                    .gap(px(m::SPACE_2))
                    .child(crate::probe::registry::probe_area(id))
                    .child(ui_icon("refresh-cw", 14.0).text_color(rgba(p.text_secondary)))
                    .child(label)
                    .on_press(move |_, _| {
                        let _ = tx.try_send(press.clone());
                    }),
            )
        })
}
