//! The cover while a chat or a page loads: the mark, what is awaited, and a thin
//! moving bar. Only the bar moves, in the steps of the common tick
//! (`anim_tick`, ten a second); its light is two halves of a gradient, since a
//! `linear_gradient` has two stops.

use gpui::prelude::*;
use gpui::{AnyElement, div, linear_color_stop, linear_gradient, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::{rgba, tint};

/// `kaminSwitchSweep` — 1.15s ease-in-out infinite.
const SWEEP_MS: u64 = 1150;
/// Шаг бегунка по общему такту (~10 положений в секунду).
const SWEEP_STEP_MS: u64 = 100;
pub(crate) const BAR_H: f32 = 3.0;

/// The sign of a wait has the size, the place and the text of the one in the
/// page (`WaitingCue.tsx`), which goes on with the same wait.
struct Sign {
    text: &'static str,
    mark: f32,
    gap: f32,
    bar: f32,
    /// Below it the page of a chat has the input.
    foot: f32,
}

const CHAT: Sign = Sign {
    text: "Loading conversation…",
    mark: 60.0,
    gap: 12.0,
    bar: 180.0,
    foot: m::WAIT_FOOT,
};
/// Until the extension is there, the place of its page begins under the head of
/// the panel; the page will have that head in it.
const CHAT_TO_COME: Sign = Sign {
    foot: m::WAIT_FOOT + m::PANEL_HEAD,
    ..CHAT
};
const PANEL: Sign = Sign {
    text: "Loading…",
    mark: 40.0,
    gap: 8.0,
    bar: 140.0,
    foot: 0.0,
};
const CONSOLE: Sign = Sign {
    text: "Connecting to session…",
    ..PANEL
};

/// The wait of the page `view`, over the whole of its panel; or of a tool whose
/// extension is still to come.
pub fn waiting_sign(view: &str, p: &'static Palette) -> AnyElement {
    page_sign(view, true, p)
}

/// Long waits settle to a still sign so they need no animation clock.
pub(super) fn page_sign(view: &str, animate: bool, p: &'static Palette) -> AnyElement {
    let of = match view {
        crate::host::webview_documents::CHAT_VIEW_ID => &CHAT,
        "claudeBridge" => &CHAT_TO_COME,
        "claudeBridgeConsoleView" | "claudeBridgeConsole" => &CONSOLE,
        _ => &PANEL,
    };
    // At the start the ring is there instead.
    let ring = crate::startup::waiting::stands_for(view);
    let reduced = ring || !animate || crate::win_integration::reduce_motion();
    let accent = rgba(p.accent_primary);
    let clear = tint(accent, 0.0);

    // `.barFill`: три стопа (transparent → accent → transparent) двумя половинами
    let sweep = div()
        .absolute()
        .top_0()
        .h_full()
        .w(gpui::relative(1.0))
        .flex()
        .child(div().h_full().flex_1().bg(linear_gradient(
            90.,
            linear_color_stop(clear, 0.),
            linear_color_stop(accent, 1.),
        )))
        .child(div().h_full().flex_1().bg(linear_gradient(
            90.,
            linear_color_stop(accent, 0.),
            linear_color_stop(clear, 1.),
        )))
        .left_0();
    let sweep = if reduced {
        sweep
    } else {
        crate::web::diag_why::tick("animation/chat-sweep");
        let at = crate::ui::anim_tick::step(SWEEP_STEP_MS) * SWEEP_STEP_MS % SWEEP_MS;
        let t = gpui::ease_in_out(at as f32 / SWEEP_MS as f32);
        sweep.left(gpui::relative(-1.0 + 2.0 * t))
    };

    div()
        .absolute()
        .inset_0()
        .flex()
        .flex_col()
        .items_center()
        .justify_center()
        .gap(px(of.gap))
        .pb(px(of.foot))
        .overflow_hidden()
        // Шторка лежит поверх области вебвью — у той скруглённые углы
        // (`panel_body_radius`, см. webview_body); без своего скругления её прямые
        // углы торчали за карточку панели.
        .rounded(px(m::panel_body_radius()))
        .child(crate::backdrop::panel_ground(p))
        .when(!ring, |sign| {
            sign.child(crate::ui::icon::mark(of.mark))
                .child(
                    div()
                        .text_size(px(m::FS_MD))
                        .font_weight(gpui::FontWeight::MEDIUM)
                        .text_color(rgba(p.text_muted))
                        .child(of.text),
                )
                .child(
                    div()
                        .relative()
                        .debug_selector(|| "wait-bar".into())
                        .w(px(of.bar))
                        .h(px(BAR_H))
                        .rounded(px(999.0))
                        .overflow_hidden()
                        .bg(tint(rgba(p.text_primary), 0.08))
                        .child(sweep),
                )
        })
        .into_any_element()
}

#[cfg(test)]
mod tests {
    use super::*;
    use gpui::{Context, Pixels, TestAppContext, Window};

    /// A panel of a chat: its head above the sign, or the sign over all of it.
    struct Panel(Option<&'static str>);
    impl Render for Panel {
        fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
            let (head, view) = match self.0 {
                Some(tool) => (m::PANEL_HEAD, tool),
                None => (0.0, crate::host::webview_documents::CHAT_VIEW_ID),
            };
            let sign = waiting_sign(view, &kamin_theme::DARK);
            div()
                .w(px(600.0))
                .h(px(900.0))
                .pt(px(head))
                .child(div().relative().size_full().child(sign))
        }
    }

    #[gpui::test]
    fn the_sign_of_a_chat_stays_in_its_place_when_the_extension_comes(cx: &mut TestAppContext) {
        let mut top = |of: Option<&'static str>| -> Pixels {
            let (_, visual) = cx.add_window_view(|_, _| Panel(of));
            visual.run_until_parked();
            visual.debug_bounds("wait-bar").unwrap().origin.y
        };
        assert_eq!(top(Some("claudeBridge")), top(None));
    }
}
