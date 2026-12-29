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
/// `.logo { width: 64px; height: 64px }`
const LOGO: f32 = 64.0;
/// `.bar { width: 180px; height: 3px }`
const BAR_W: f32 = 180.0;
pub(crate) const BAR_H: f32 = 3.0;

/// Шторка переключения чата — брендовый лоадер с подписью по умолчанию.
pub fn chat_switch_skeleton(p: &'static Palette) -> AnyElement {
    brand_loader(p, "Loading conversation…")
}

/// Единый брендовый лоадер (марка + свечение + бегущая полоса).
/// Используется шторкой чата И скелетом загрузки вебвью-панелей — загрузка
/// везде выглядит одинаково, а не зоопарком разных плейсхолдеров.
pub fn brand_loader(p: &'static Palette, caption: &'static str) -> AnyElement {
    let reduced = crate::win_integration::reduce_motion();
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
        .gap(px(18.0))
        .p(px(24.0))
        .overflow_hidden()
        // Шторка лежит поверх области вебвью — у той скруглённые углы
        // (`panel_body_radius`, см. webview_body); без своего скругления её прямые
        // углы торчали за карточку панели.
        .rounded(px(m::panel_body_radius()))
        .child(crate::backdrop::panel_ground(p))
        .child(crate::ui::icon::mark(LOGO))
        .child(
            // `.caption` — fs-sm, text-muted, трекинг .01em
            div()
                .text_size(px(m::FS_SM))
                .letter_spacing(px(m::FS_SM * 0.01))
                .text_color(rgba(p.text_muted))
                .child(caption),
        )
        .child(
            // `.bar` — 180×3, r 999, подложка text-primary 8 %
            div()
                .relative()
                .w(px(BAR_W))
                .h(px(BAR_H))
                .rounded(px(999.0))
                .overflow_hidden()
                .bg(tint(rgba(p.text_primary), 0.08))
                .child(sweep),
        )
        .into_any_element()
}
