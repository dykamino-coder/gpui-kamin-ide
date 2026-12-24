//! Карточка внешнего тоста — порт `toast-card.ts` (`buildToastCard`).
//!
//! Ряд «точка + заголовок (до 3 строк) + бейдж +N + ×», сообщение (3 строки), ряд кнопок
//! справа и полоса обратного отсчёта внизу. Общий ToastTimer приостанавливает
//! полосу и закрытие при hover/focus, даёт запас после ухода; ошибки постоянны.

use super::{
    activate::Activate,
    focus_ring::{self, FocusRing},
    toasts::ToastTimer,
};
use crate::ui::toast_metrics::{
    BAR_H, BODY_PAD, CARD_ALPHA, CARD_ALPHA_HOVER, CARD_GAP, CARD_PAD_X, CARD_PAD_Y, CARD_RADIUS,
    DOT, MESSAGE_LINES, TITLE_LINE_H, TITLE_LINES, action_btn, fit_window,
};
use std::{sync::Arc, time::Duration};

use gpui::prelude::*;
use gpui::{Context, Window, div, px};
use kamin_metrics as m;

use crate::colors::{rgba, tint};
use crate::toast::{AUTO_DISMISS, ToastKind, ToastOpts};

mod clock;

pub struct ToastView {
    id: u64,
    opts: ToastOpts,
    pub overflow: usize,
    timer: Arc<ToastTimer>,
    clock: clock::Clock,
    hovered: bool,
    hwnd: isize,
}

impl ToastView {
    pub fn new(id: u64, opts: ToastOpts, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let severity = if matches!(opts.kind, ToastKind::Error) {
            "error"
        } else {
            "info"
        };
        let timer = Arc::new(ToastTimer::new(
            opts.sticky,
            severity,
            AUTO_DISMISS.as_millis() as u32,
        ));
        let clock = clock::Clock::new(&timer, window, cx);
        Self {
            id,
            opts,
            overflow: 0,
            timer,
            clock,
            hovered: false,
            hwnd: crate::toast::raw_hwnd(window),
        }
    }
}

impl Render for ToastView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        focus_ring::begin_frame(window, cx);
        self.hovered = crate::toast::cursor_over(self.hwnd);
        self.timer.set_hovered(self.hovered);
        self.clock
            .update(self.timer.running(), super::toast_timer::PROGRESS_STEP_MS);
        if self.timer.expired() {
            let id = self.id;
            let timer = self.timer.clone();
            cx.defer(move |cx| {
                if timer.expired() {
                    crate::toast::close(id, cx);
                }
            });
        }
        let p = kamin_theme::current_palette();
        let accent = self.opts.kind.accent(p);
        let id = self.id;
        let bg = if self.hovered {
            tint(rgba(p.bg_surface), CARD_ALPHA_HOVER)
        } else {
            tint(rgba(p.bg_primary), CARD_ALPHA)
        };
        let left =
            1.0 - crate::toast::progress(Duration::from_millis(self.timer.active_ms().into()));

        let mut actions = div()
            .flex()
            .gap(px(CARD_GAP))
            .justify_end()
            .child(
                action_btn("Dismiss".into(), false, accent, p)
                    .focus_ring(&format!("external-toast-dismiss-{id}"), 4.0, accent)
                    .on_press(move |_, cx| cx.defer(move |cx| crate::toast::close(id, cx))),
            )
            .child(
                action_btn("Details".into(), false, accent, p)
                    .focus_ring(&format!("external-toast-details-{id}"), 4.0, accent)
                    .on_press(move |_, cx| {
                        if let Some(tx) = crate::host_link::event_tx() {
                            let _ = tx.try_send(crate::events::ShellEvent::ShowToastDetails(
                                String::new(),
                            ));
                        }
                        crate::toast::focus_main();
                        cx.defer(move |cx| crate::toast::close(id, cx));
                    }),
            );
        let last = self.opts.actions.len().saturating_sub(1);
        for (i, label) in self.opts.actions.iter().enumerate() {
            actions = actions.child(
                action_btn(label.clone(), i == last, accent, p)
                    .focus_ring(&format!("external-toast-action-{id}-{i}"), 4.0, accent)
                    .on_press(move |_, cx| {
                        crate::toast::focus_main();
                        cx.defer(move |cx| crate::toast::close(id, cx));
                    }),
            );
        }
        let focus_id = format!("external-toast-root-{id}");
        let timer = self.timer.clone();
        let body = div()
            .id("external-toast-body")
            .size_full()
            .p(px(BODY_PAD))
            .child(
                div()
                    .id("toast-card")
                    .w_full()
                    .min_h(px(crate::toast::HEIGHT - 2.0 * BODY_PAD))
                    .relative()
                    .overflow_hidden()
                    .flex()
                    .flex_col()
                    .gap(px(CARD_GAP))
                    .px(px(CARD_PAD_X))
                    .py(px(CARD_PAD_Y))
                    .rounded(px(CARD_RADIUS))
                    .border_1()
                    .border_color(accent)
                    .bg(bg)
                    .text_size(px(m::FS_LABEL))
                    .text_color(rgba(p.text_primary))
                    .child(
                        div()
                            .flex()
                            .items_start()
                            .gap(px(m::SPACE_2))
                            .child(
                                div()
                                    .w(px(DOT))
                                    .h(px(DOT))
                                    .mt(px((TITLE_LINE_H - DOT) / 2.0))
                                    .rounded_full()
                                    .flex_shrink_0()
                                    .bg(accent),
                            )
                            .child(
                                div()
                                    .flex_1()
                                    .min_w(px(0.))
                                    .overflow_hidden()
                                    .line_height(px(TITLE_LINE_H))
                                    .line_clamp(TITLE_LINES)
                                    .text_ellipsis()
                                    .font_weight(gpui::FontWeight::SEMIBOLD)
                                    .child(self.opts.title.clone()),
                            )
                            .when(self.overflow > 0, |d| {
                                d.child(
                                    div()
                                        .flex_shrink_0()
                                        .px(px(7.0))
                                        .py(px(2.0))
                                        .rounded(px(10.0))
                                        .bg(accent)
                                        .text_size(px(m::FS_SECONDARY))
                                        .font_weight(gpui::FontWeight::SEMIBOLD)
                                        .text_color(rgba(p.accent_action_fg))
                                        .child(format!("+{}", self.overflow)),
                                )
                            })
                            .child(
                                div()
                                    .id("toast-close")
                                    .flex_shrink_0()
                                    .px(px(m::SPACE_2))
                                    .py(px(m::SPACE_1))
                                    .rounded(px(4.0))
                                    .text_size(px(16.0))
                                    .text_color(rgba(p.text_muted))
                                    .cursor_pointer()
                                    .hover({
                                        let hb = rgba(p.bg_surface);
                                        let hf = rgba(p.text_primary);
                                        move |s| s.bg(hb).text_color(hf)
                                    })
                                    .child("×")
                                    .focus_ring(&format!("external-toast-close-{id}"), 4.0, accent)
                                    .on_press(move |_, cx| {
                                        cx.defer(move |cx| crate::toast::close(id, cx));
                                    }),
                            ),
                    )
                    .child(
                        div()
                            .flex_grow_1()
                            .flex_shrink_0()
                            .overflow_hidden()
                            .text_size(px(m::FS_SECONDARY))
                            .line_height(px(m::FS_SECONDARY * 1.3))
                            .line_clamp(MESSAGE_LINES)
                            .text_ellipsis()
                            .text_color(rgba(p.text_secondary))
                            .child(self.opts.message.clone()),
                    )
                    .child(actions)
                    .child(fit_window(id))
                    .when(!self.timer.persistent(), |d| {
                        d.child(
                            div()
                                .absolute()
                                .bottom_0()
                                .left_0()
                                .h(px(BAR_H))
                                .w(gpui::relative(left))
                                .bg(accent),
                        )
                    }),
            )
            .on_hover(move |hovered, window, _| {
                timer.set_hovered(*hovered);
                window.refresh();
            })
            .focus_ring(&focus_id, CARD_RADIUS, accent)
            .tab_stop(false);
        super::toast_focus::watch(body, focus_id, self.timer.clone()).into_any_element()
    }
}
