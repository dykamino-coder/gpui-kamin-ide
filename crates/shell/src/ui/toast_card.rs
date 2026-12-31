//! A note over other programs. It looks like a note in the window, but has a
//! ground of its own: the pointer or the keyboard on it holds its time.

use super::{
    focus_ring::{self, FocusRing},
    toasts::ToastTimer,
};
use crate::ui::icon::ui_icon;
use crate::ui::popover::button::{Kind, button};
use crate::ui::popover::menu::icon_button;
use crate::ui::toast_metrics::{BAR_H, BODY_PAD, MESSAGE_LINES, RADIUS, TITLE_LINES, fit_window};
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
        let left =
            1.0 - crate::toast::progress(Duration::from_millis(self.timer.active_ms().into()));
        let labels = std::iter::once("Details").chain(self.opts.actions.iter().map(String::as_str));
        let actions = labels.enumerate().map(|(i, label)| {
            // The first answer of the program is the likely one.
            let kind = if i == 1 { Kind::Main } else { Kind::Quiet };
            let name = format!("external-toast-action-{id}-{i}");
            button(name, label.to_string(), kind, false, p, move |_, cx| {
                if i == 0
                    && let Some(tx) = crate::host_link::event_tx()
                {
                    let _ = tx.try_send(crate::events::ShellEvent::ShowToastDetails(String::new()));
                }
                crate::toast::focus_main();
                cx.defer(move |cx| crate::toast::close(id, cx));
            })
        });
        let title = div()
            .flex()
            .items_start()
            .gap(px(m::SPACE_2))
            .child(
                div()
                    .flex_1()
                    .min_w(px(0.))
                    .overflow_hidden()
                    .line_clamp(TITLE_LINES)
                    .text_ellipsis()
                    .font_weight(gpui::FontWeight(560.0))
                    .text_color(rgba(p.text_primary))
                    .child(self.opts.title.clone()),
            )
            .when(self.overflow > 0, |row| {
                row.child(
                    div()
                        .flex_shrink_0()
                        .px(px(7.0))
                        .rounded_full()
                        .bg(rgba(p.bg_surface))
                        .text_size(px(m::FS_XS))
                        .child(format!("+{}", self.overflow)),
                )
            });
        let content = div()
            .flex_1()
            .min_w(px(0.))
            .flex()
            .flex_col()
            .child(title)
            .child(
                div()
                    .flex_grow_1()
                    .flex_shrink_0()
                    .overflow_hidden()
                    .line_clamp(MESSAGE_LINES)
                    .text_ellipsis()
                    .child(self.opts.message.clone()),
            )
            .child(
                div()
                    .flex()
                    .flex_wrap()
                    .gap(px(m::SPACE_2))
                    .mt(px(9.0))
                    .children(actions),
            );
        let close = icon_button(
            format!("external-toast-close-{id}"),
            "x",
            "Dismiss",
            false,
            p,
            move |_, cx| cx.defer(move |cx| crate::toast::close(id, cx)),
        );
        let focus_id = format!("external-toast-root-{id}");
        let timer = self.timer.clone();
        let body = div()
            .id("external-toast-body")
            .size_full()
            .p(px(BODY_PAD))
            // This window has no Root above it that would name the font.
            .font(crate::ui::typo::ui_font())
            .child(
                div()
                    .id("toast-card")
                    .w_full()
                    .min_h(px(crate::toast::HEIGHT - 2.0 * BODY_PAD))
                    .relative()
                    .overflow_hidden()
                    .flex()
                    .gap(px(m::SPACE_3))
                    .pt(px(13.0))
                    .pr(px(m::SPACE_3))
                    .pb(px(13.0))
                    .pl(px(m::SPACE_4))
                    .rounded(px(RADIUS))
                    .border_1()
                    .border_color(rgba(p.ring))
                    // Other programs lie under it, not our picture.
                    .bg(rgba(p.raise))
                    .text_size(px(m::FS_TAB))
                    .line_height(gpui::relative(1.5))
                    .text_color(rgba(p.text_secondary))
                    .child(
                        ui_icon(self.opts.kind.icon(), 16.0)
                            .flex_shrink_0()
                            .mt(px(2.0))
                            .text_color(accent),
                    )
                    .child(content)
                    .child(close)
                    .child(fit_window(id))
                    .when(!self.timer.persistent(), |d| {
                        d.child(
                            div()
                                .absolute()
                                .bottom_0()
                                .left(px(RADIUS))
                                .right(px(RADIUS))
                                .h(px(BAR_H))
                                .child(
                                    div()
                                        .h_full()
                                        .rounded(px(BAR_H / 2.0))
                                        .w(gpui::relative(left))
                                        .bg(tint(accent, 0.55)),
                                ),
                        )
                    }),
            )
            .on_hover(move |hovered, window, _| {
                timer.set_hovered(*hovered);
                window.refresh();
            })
            .focus_ring(&focus_id, RADIUS, rgba(p.accent_primary))
            .tab_stop(false);
        super::toast_focus::watch(body, focus_id, self.timer.clone()).into_any_element()
    }
}
