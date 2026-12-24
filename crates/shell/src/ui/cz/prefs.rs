//! Строки настроек: состояние загрузки и клавиатурная активация.

use crate::colors::rgba;
use crate::events::CzEvent;
use crate::host_link::ShellEvent;
use crate::ui::activate::Activate;
use crate::ui::focus_ring::FocusRing;
use crate::ui::icon::codicon;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;

// Компонент дизайн-системы: аргументы — его пропсы.
#[allow(clippy::too_many_arguments)]
/// Чекбокс-строка настроек (label + описание).
pub(crate) fn pref_row(
    id: &'static str,
    key: &'static str,
    label: &'static str,
    desc: &'static str,
    value: bool,
    loaded: bool,
    tx: &Sender<ShellEvent>,
    p: &Palette,
) -> AnyElement {
    let tx = tx.clone();
    // `.row` — gap 10, padding 4px 0, БЕЗ фона, радиуса и ховера (оригинал
    // `SettingsPanel.module.css:37-45`)
    let row = div()
        .id(id)
        .flex()
        .items_start()
        .gap(px(10.0))
        .py(px(4.0))
        .cursor_pointer()
        // ховера у строки настроек в оригинале НЕТ (`.row` без :hover)
        .on_press(move |_, _| {
            // до загрузки префов строка неактивна (оригинал ставит
            // `disabled` на input — клик не должен уходить)
            if loaded {
                let _ = tx.try_send(ShellEvent::Cz(CzEvent::SetPref(key, !value)));
            }
        })
        .child(
            // Нативный `<input type="checkbox">`: 12×12, r2, `margin-top: 2px`.
            // Незажатый — белая заливка с рамкой `#767676`, зажатый — системный
            // accent `#0078d4` с белой галкой (Chromium на Windows).
            // Собственные 16×16 r4 сдвигали текст строки на +2.4.
            div()
                .flex_shrink_0()
                .mt(px(2.0))
                .w(px(12.0))
                .h(px(12.0))
                .rounded(px(2.0))
                .border_1()
                // `:disabled` Chromium красит сам: незажатый — заливка
                // #EFEFEF с рамкой #C6C6C6, зажатый — сплошной #C6C6C6 с
                // белой галкой. Гашение `opacity .5` поверх белого давало
                // светло-серый, а не эти тона
                .border_color(if loaded {
                    gpui::rgb(0x767676)
                } else {
                    gpui::rgb(0xc6c6c6)
                })
                .bg(if loaded {
                    gpui::rgb(0xffffff)
                } else {
                    gpui::rgb(0xefefef)
                })
                .flex()
                .items_center()
                .justify_center()
                .when(value, |d| {
                    let (fill, border) = if loaded {
                        (gpui::rgb(0x0078d4), gpui::rgb(0x0078d4))
                    } else {
                        (gpui::rgb(0xc6c6c6), gpui::rgb(0xc6c6c6))
                    };
                    d.bg(fill)
                        .border_color(border)
                        // Глиф — ТЕКСТ: без явной строчной высоты его
                        // line-box (≈1.25 кегля = 12.5 при боксе 12) выше
                        // контейнера, и галка съезжала вниз-вбок.
                        // Приравниваем line-height к кеглю — тогда
                        // flex-центрирование ставит её ровно
                        // (баг найден юзером)
                        .child(
                            div()
                                .flex()
                                .items_center()
                                .justify_center()
                                .w(px(10.0))
                                .h(px(10.0))
                                .line_height(px(10.0))
                                .child(codicon("\u{eab2}", 10.0).text_color(gpui::white())),
                        )
                }),
        )
        .child(
            div()
                .flex()
                .flex_col()
                .flex_1()
                .min_w(px(0.))
                .gap(px(2.0))
                .child(
                    // `.row { font-size: 13px }`
                    div()
                        .text_size(px(m::FS_MD))
                        .text_color(rgba(p.text_primary))
                        .child(label),
                )
                .child(
                    // `.rowDesc` — 11px, line-height 1.5, без своей max-width
                    div()
                        .text_size(px(m::FS_XS))
                        .line_height(px(m::FS_XS * 1.5))
                        .text_color(rgba(p.text_muted))
                        .child(desc),
                ),
        );
    if loaded {
        row.focus_ring(id, 2.0, rgba(p.accent_primary))
            .into_any_element()
    } else {
        row.cursor(gpui::CursorStyle::OperationNotAllowed)
            .into_any_element()
    }
}
