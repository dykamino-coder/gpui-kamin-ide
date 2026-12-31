//! Карточка уведомления: действия, общий таймер, фокус и раскрытие полного текста.

use super::*;
use crate::colors::tint;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::ui_icon;
use crate::ui::popover::button::{Kind, button};
use crate::ui::popover::glass;
use crate::ui::popover::menu::icon_button;
use gpui::{Animation, AnimationExt, AnyElement, SharedString, relative};
use std::{sync::atomic::Ordering, time::Duration};

const RADIUS: f32 = 16.0;

pub(super) fn toast_card(
    t: &Toast,
    timer: Option<&Arc<ToastTimer>>,
    tx: &Sender<ShellEvent>,
    p: &'static Palette,
) -> AnyElement {
    let g = &p.glass;
    let title = (t.title.as_ref()).map(|title| {
        div()
            .font_weight(gpui::FontWeight(560.0))
            .text_color(rgba(g.ink))
            .line_clamp(TITLE_LINES)
            .text_ellipsis()
            .child(title.clone())
    });
    let message = div()
        .line_clamp(MESSAGE_LINES)
        .text_ellipsis()
        .child(t.message.clone());
    let actions = std::iter::once("Details").chain(t.actions.iter().map(String::as_str));
    let actions = actions
        .enumerate()
        .skip(usize::from(t.id == Toast::UNSENT_ID))
        .map(|(i, label)| {
            // The first answer of the program is the likely one.
            let kind = if i == 1 { Kind::Main } else { Kind::Quiet };
            let event = if i == 0 {
                ShellEvent::ShowToastDetails(t.id.clone())
            } else {
                ShellEvent::ToastAction(t.id.clone(), label.to_string())
            };
            let (id, tx) = (format!("toast-act-{}-{label}", t.id), tx.clone());
            button(id, label.to_string(), kind, false, p, move |_, _| {
                let _ = tx.try_send(event.clone());
            })
        });
    let content = div()
        .flex_1()
        .min_w(px(0.))
        .flex()
        .flex_col()
        .children(title)
        .child(message)
        .child(
            div()
                .flex()
                .flex_wrap()
                .gap(px(8.0))
                .mt(px(9.0))
                .children(actions),
        );
    let sign = ui_icon(severity_icon(&t.severity), 16.0)
        .flex_shrink_0()
        .mt(px(2.0))
        .text_color(severity_color(&t.severity, p));
    let (tx_dismiss, id) = (tx.clone(), t.id.clone());
    let dismiss = icon_button(
        format!("toast-x-{}", t.id),
        "x",
        "Dismiss",
        false,
        p,
        move |_, _| {
            let _ = tx_dismiss.try_send(ShellEvent::DismissToast(id.clone()));
        },
    );
    let closing = timer
        .map(|tm| tm.closing.load(Ordering::Relaxed))
        .unwrap_or(false);
    let mut card = glass::card(RADIUS, crate::ui::shadows::pop().to_vec(), p)
        .id(SharedString::from(format!("toast-{}", t.id)))
        .occlude()
        .max_w(px(TOAST_MAX_W))
        .flex()
        .items_start()
        .gap(px(12.0))
        .pt(px(13.0))
        .pr(px(12.0))
        .pb(px(13.0))
        .pl(px(16.0))
        .text_size(px(m::FS_TAB))
        .line_height(relative(1.5))
        .child(sign)
        .child(content)
        .child(dismiss);

    if let Some(tm) = timer {
        let tm_h = tm.clone();
        card = card.on_hover(move |hovering, window, _| {
            tm_h.set_hovered(*hovering);
            window.refresh();
        });
        if !tm.persistent() && !closing {
            if tm.running() {
                crate::ui::anim_tick::step(crate::ui::toast_timer::PROGRESS_STEP_MS.into());
            }
            let life = t.life_ms();
            let active = tm.active_ms().min(life) as f32;
            card = card.child(
                div()
                    .absolute()
                    .bottom_0()
                    .left(px(RADIUS))
                    .right(px(RADIUS))
                    .h(px(2.0))
                    .child(
                        div()
                            .h_full()
                            .rounded(px(1.0))
                            .bg(tint(severity_color(&t.severity, p), 0.55))
                            .w(relative(1.0 - active / life as f32)),
                    ),
            );
        }
    }

    let focus_id = format!("toast-root-{}", t.id);
    let card = card
        .focus_ring(&focus_id, RADIUS, rgba(p.accent_primary))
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
