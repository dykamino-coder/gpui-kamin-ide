//! What a panel shows instead of its page: the sign of a wait, or a reason and a retry.

use crate::events::TermEvent;
use crate::ui::activate::Activate;
use crate::ui::ds::buttons::{DsBtn, ds_btn};
use crate::ui::icon::ui_icon;
use crate::ui::orb::orb;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::time::Duration;

use crate::colors::rgba;
use crate::host_link::ShellEvent;

/// It has no ground: the page under it is not drawn meanwhile (`page_place`).
fn card() -> gpui::Div {
    super::webview_body::panel_overlay()
}

/// The wait of the page `view`, or of a tool whose extension is still to come: at
/// first the bare panel, then the sign.
pub fn skeleton(view: &str, waited: Duration) -> AnyElement {
    let sign = (waited >= m::WAIT_QUIET).then(|| orb(view, waited, 1.0));
    card().children(sign).into_any_element()
}

pub(crate) fn page_error(id: &str, tx: &Sender<ShellEvent>, p: &'static Palette) -> AnyElement {
    error_card(
        "This page didn't start",
        "KaminADE will try again. Retry reloads this page now.",
        ShellEvent::Term(TermEvent::RetryView(id.to_string())),
        tx,
        p,
    )
}

pub fn load_error(view_id: &str, tx: &Sender<ShellEvent>, p: &'static Palette) -> AnyElement {
    error_card(
        "This panel didn't load",
        "Waiting for the extension host. Retry asks for the panel now.",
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
    card()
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

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Render, TestAppContext, Window};

    struct Waits;
    impl Render for Waits {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            div().size_full().child(skeleton("tools", Duration::ZERO))
        }
    }

    /// In the sidebar a dark sheet came with the wait and went with it.
    #[gpui::test]
    fn a_wait_lays_no_ground_over_that_of_its_panel(cx: &mut TestAppContext) {
        let (_, cx) = cx.add_window_view(|_, _| Waits);
        cx.update(|window, cx| {
            window.draw(cx).clear(cx);
            assert!(window.painted_quads().is_empty());
        });
    }
}
