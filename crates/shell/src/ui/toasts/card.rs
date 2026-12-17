//! Карточка уведомления: действия, общий таймер, фокус и раскрытие полного текста.

use super::*;
use crate::ui::{activate::Activate, focus_ring::FocusRing};
use crate::{colors::tint, ui::icon::codicon};
use gpui::{Animation, AnimationExt, AnyElement, SharedString, relative};
use std::{sync::atomic::Ordering, time::Duration};

pub(super) fn toast_card(
    t: &Toast,
    timer: Option<&Arc<ToastTimer>>,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let mut content = div().flex_1().min_w(px(0.)).flex().flex_col();
    if let Some(title) = &t.title {
        content = content.child(
            div()
                .mb(px(2.0))
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgba(p.text_primary))
                .line_clamp(TITLE_LINES)
                .text_ellipsis()
                .child(title.clone()),
        );
    }
    content = content.child(
        div()
            .text_color(rgba(p.text_secondary))
            .line_clamp(MESSAGE_LINES)
            .text_ellipsis()
            .child(t.message.clone()),
    );
    {
        let labels = std::iter::once(("Details", true))
            .chain(t.actions.iter().map(|label| (label.as_str(), false)));
        let mut actions = div()
            .flex()
            .flex_wrap()
            .gap(px(m::SPACE_2))
            .mt(px(m::SPACE_2));
        for (label, details) in labels {
            let hover = tint(rgba(p.accent_primary), 0.14);
            let tx = tx.clone();
            let id = t.id.clone();
            actions = actions.child(
                div()
                    .id(SharedString::from(format!("toast-act-{}-{label}", t.id)))
                    .px(px(m::SPACE_3))
                    .py(px(2.0))
                    .rounded(px(m::RADIUS_XS))
                    .border_1()
                    .border_color(tint(rgba(p.accent_primary), 0.4))
                    .text_size(px(m::FS_XS))
                    .text_color(rgba(p.accent_primary))
                    .cursor_pointer()
                    .hover(move |s| s.bg(hover))
                    .focus_ring(
                        &format!("toast-act-{}-{label}", t.id),
                        m::RADIUS_XS,
                        rgba(p.accent_primary),
                    )
                    .on_press({
                        let label = label.to_string();
                        move |_, _| {
                            let event = if details {
                                ShellEvent::ShowToastDetails(id.clone())
                            } else {
                                ShellEvent::ToastAction(id.clone(), label.clone())
                            };
                            let _ = tx.try_send(event);
                        }
                    })
                    .child(label.to_string()),
            );
        }
        content = content.child(actions);
    }

    let tx_dismiss = tx.clone();
    let id = t.id.clone();
    let closing = timer
        .map(|tm| tm.closing.load(Ordering::Relaxed))
        .unwrap_or(false);
    let mut card = div()
        .id(SharedString::from(format!("toast-{}", t.id)))
        .occlude()
        .relative()
        .max_w(px(TOAST_MAX_W))
        .flex()
        .items_start()
        .gap(px(m::SPACE_3))
        .p(px(m::SPACE_3))
        .px(px(m::SPACE_4))
        .rounded(px(m::RADIUS_MD))
        .bg(rgba(p.bg_surface))
        .border_1()
        .border_color(tint(rgba(p.bg_surface), 0.7))
        .text_size(px(m::FS_SM))
        .child(
            codicon(severity_glyph(&t.severity), 16.0)
                .flex_shrink_0()
                .mt(px(2.0))
                .text_color(severity_color(&t.severity, p)),
        )
        .child(content)
        .child(
            div()
                .id(SharedString::from(format!("toast-x-{}", t.id)))
                .flex_shrink_0()
                .w(px(16.0))
                .h(px(16.0))
                .flex()
                .items_center()
                .justify_center()
                .text_size(px(m::FS_XS))
                .text_color(rgba(p.text_disabled))
                .cursor_pointer()
                .hover(|s| s.text_color(rgba(p.text_primary)))
                .focus_ring(
                    &format!("toast-x-{}", t.id),
                    m::RADIUS_XS,
                    rgba(p.accent_primary),
                )
                .on_press(move |_, _| {
                    let _ = tx_dismiss.try_send(ShellEvent::DismissToast(id.clone()));
                })
                .child(codicon(CLOSE, 16.0)),
        );

    if let Some(tm) = timer {
        let tm_h = tm.clone();
        card = card.on_hover(move |hovering, _, _| {
            tm_h.set_hovered(*hovering);
        });
        if !tm.persistent() && !closing {
            let tm_bar = tm.clone();
            let life = t.life_ms();
            card = card.child(
                div()
                    .absolute()
                    .bottom_0()
                    .left(px(m::RADIUS_MD))
                    .right(px(m::RADIUS_MD))
                    .h(px(2.0))
                    .child(
                        div()
                            .h_full()
                            .rounded(px(1.0))
                            .bg(tint(severity_color(&t.severity, p), 0.55))
                            .with_animation(
                                SharedString::from(format!("toast-bar-{}", t.id)),
                                Animation::new(Duration::from_secs(1)).repeat(),
                                move |d, _| {
                                    crate::web::diag_why::tick("animation/toast-bar");
                                    let active = tm_bar.active_ms().min(life) as f32;
                                    d.w(relative(1.0 - active / life as f32))
                                },
                            ),
                    ),
            );
        }
    }

    let focus_id = format!("toast-root-{}", t.id);
    let card = card
        .focus_ring(&focus_id, m::RADIUS_MD, rgba(p.accent_primary))
        .tab_stop(false);
    let card = if closing {
        card.with_animation(
            SharedString::from(format!("toast-out-{}", t.id)),
            Animation::new(Duration::from_millis(TOAST_OUT_MS)).with_easing(gpui::ease_in_out),
            |d, delta| d.mr(px(-delta * 48.0)).opacity(1.0 - delta),
        )
        .into_any_element()
    } else {
        card.with_animation(
            SharedString::from(format!("toast-in-{}", t.id)),
            Animation::new(Duration::from_millis(TOAST_OUT_MS)).with_easing(gpui::ease_out_quint()),
            |d, delta| d.mr(px(-(1.0 - delta) * 48.0)).opacity(delta),
        )
        .into_any_element()
    };
    match timer {
        Some(timer) => {
            super::super::toast_focus::watch(card, focus_id, timer.clone()).into_any_element()
        }
        None => card,
    }
}
