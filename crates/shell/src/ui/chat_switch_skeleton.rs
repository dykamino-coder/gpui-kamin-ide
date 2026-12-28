//! Накрывашка переключения сессии (`ChatSwitchSkeleton.tsx` + `.module.css`,
//! элементы 72/76). Спокойное брендовое ожидание: марка KaminIDE со
//! статичным свечением над тонкой бегущей полосой — вместо пустой панели.
//!
//! Анимирована только полоса, и та — шагами общего такта `anim_tick`
//! (10 кадров окна в секунду): каждый шаг любой анимации перерисовывает всё
//! окно, а «дыхание» свечения и «парение» логотипа держали окно на 60 кадрах
//! всю загрузку. Свечение застыло на середине прежнего
//! «дыхания» (непрозрачность 0,75).
//!
//! Ограничения gpui и обходы:
//! - нет `filter: blur/drop-shadow` → свечение собрано из колец, тень
//!   логотипа не воспроизводится;
//! - бегунок полосы — абсолютный бокс, чей `left` едет от −100 % до +100 %,
//!   градиент собран из двух двухстоповых половин (у `linear_gradient` в gpui
//!   ровно два стопа).

use gpui::prelude::*;
use gpui::{AnyElement, SharedString, div, img, linear_color_stop, linear_gradient, px};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::{rgba, tint};

/// `kaminSwitchSweep` — 1.15s ease-in-out infinite.
const SWEEP_MS: u64 = 1150;
/// Шаг бегунка по общему такту (~10 положений в секунду).
const SWEEP_STEP_MS: u64 = 100;
/// `.brand { width: 96px; height: 96px }`
const BRAND: f32 = 96.0;
/// `.glow { width: 150px; height: 150px }`
const GLOW: f32 = 150.0;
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

    // `.glow`: радиальный градиент — ВЕКТОРНО, концентрическими полупрозрачными
    // кругами, БЕЗ запечённого спрайта. Спрайт живёт в общем атласе картинок, а
    // GPU-путь CEF копирует кадры вью в те же атласные текстуры и перезаписывал
    // регион спрайта чужим содержимым — вокруг логотипа рисовался квадрат с
    // куском другой панели вместо свечения.
    let glow = div()
        .absolute()
        .child({
            let mut stack = div().relative().size_full();
            // Много тонких колец с приращениями по smoothstep-профилю —
            // суммарная альфа к центру повторяет радиальный градиент без
            // видимых ступеней (3-4 круга читались как «кольца»).
            const RINGS: usize = 14;
            const PEAK: f32 = 0.26;
            let smooth = |t: f32| t * t * (3.0 - 2.0 * t);
            let mut cum = 0.0f32;
            for i in 0..RINGS {
                let t = (i + 1) as f32 / RINGS as f32;
                let target = PEAK * smooth(t);
                // Поправка композитинга: кольцо добавляет ровно недостающую
                // до целевой суммарную альфу поверх уже наложенных.
                let a = ((target - cum) / (1.0 - cum)).max(0.0);
                cum = target;
                let k = 1.0 - 0.88 * t; // радиус от 100 % до 12 %
                let size = GLOW * k;
                let off = (GLOW - size) / 2.0;
                stack = stack.child(
                    div()
                        .absolute()
                        .left(px(off))
                        .top(px(off))
                        .w(px(size))
                        .h(px(size))
                        .rounded(px(size / 2.0))
                        .bg(tint(accent, a)),
                );
            }
            stack
        })
        .w(px(GLOW))
        .h(px(GLOW))
        .left(px((BRAND - GLOW) / 2.0))
        .top(px((BRAND - GLOW) / 2.0));
    // Середина прежнего «дыхания» 0.5→1→0.5.
    let glow = glow.opacity(0.75);

    // `.logo` — 64×64, неподвижен
    let logo = div()
        .absolute()
        .w(px(LOGO))
        .h(px(LOGO))
        .left(px((BRAND - LOGO) / 2.0))
        .child(
            img(SharedString::from("icons/kaminoid.svg"))
                .w(px(LOGO))
                .h(px(LOGO)),
        )
        .top(px((BRAND - LOGO) / 2.0));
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
        .child(
            // `.brand` — 96×96, свечение позади марки и вне потока
            div()
                .relative()
                .w(px(BRAND))
                .h(px(BRAND))
                .child(glow)
                .child(logo),
        )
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
