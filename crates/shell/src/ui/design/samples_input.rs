//! Семплы: строка списка, поле ввода.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

/// The rows of the sidebar: the chosen one stands on a raised ground.
pub(crate) fn sample_list_item(p: &Palette) -> AnyElement {
    let rows: [(&'static str, &'static str, bool, bool); 4] = [
        ("\u{ea83}", "Sessions", false, false),
        ("\u{eb51}", "Settings", true, false),
        ("\u{eae6}", "Extensions", false, false),
        ("\u{ead0}", "Disabled", false, true),
    ];
    let mut list = div()
        .flex()
        .flex_col()
        .gap(px(2.0))
        .w_full()
        .max_w(px(280.0));
    for (glyph, label, active, disabled) in rows {
        let hover_bg = rgba(p.raise);
        let mut row = div()
            .id(label)
            .flex()
            .items_center()
            .gap(px(m::SPACE_2))
            .w_full()
            .px(px(m::SPACE_3))
            .py(px(m::SPACE_2))
            .rounded(px(m::RADIUS_ITEM))
            .text_size(px(m::FS_LINE))
            .text_color(rgba(p.text_secondary))
            // `.listItem { cursor: pointer }`, `.listItemDisabled { cursor:
            // not-allowed }` — курсора у семпла не было вовсе
            .cursor(if disabled {
                gpui::CursorStyle::OperationNotAllowed
            } else {
                gpui::CursorStyle::PointingHand
            })
            .child(crate::ui::icon::codicon(glyph, 14.0))
            .child(
                // `.tabLabel { overflow: hidden; text-overflow: ellipsis;
                // min-width: 0 }`
                div()
                    .min_w(px(0.))
                    .overflow_hidden()
                    .text_ellipsis()
                    .whitespace_nowrap()
                    .child(label),
            );
        if active {
            row = row.bg(rgba(p.bg_surface)).text_color(rgba(p.text_primary));
        } else if disabled {
            row = row.opacity(0.45);
        } else {
            row = row.hover(move |s| s.bg(hover_bg).text_color(rgba(p.text_primary)));
        }
        list = list.child(row);
    }
    list.into_any_element()
}
/// `.input` — 8/12, border bg-surface, r-sm, bg-base, fs-md, max-w 360;
/// `:focus` → рамка accent-primary. Это ЖИВОЙ `<input>` оригинала
/// (`component-samples.tsx:88-94`), а не статичный div.
pub(crate) fn sample_input(
    input: Option<&gpui::Entity<gpui_component::input::InputState>>,
    focused: bool,
    p: &Palette,
) -> AnyElement {
    let box_ = div()
        .w_full()
        .max_w(px(360.0))
        .px(px(m::SPACE_3))
        .py(px(m::SPACE_2))
        .rounded(px(10.0))
        .bg(rgba(p.raise))
        .border_1()
        .border_color(rgba(if focused {
            p.accent_primary
        } else {
            p.line
        }))
        .text_size(px(m::FS_MD))
        // `color: var(--text-primary)` — цвет НАБРАННОГО текста
        .text_color(rgba(p.text_primary));
    match input {
        Some(state) => box_
            .child({
                use gpui_component::Sizable as _;
                gpui_component::input::Input::new(state)
                    .appearance(false)
                    // Input берёт кегль из своего Size (×0.875)
                    .with_size(gpui_component::Size::Size(px(m::FS_MD / 0.875)))
            })
            .into_any_element(),
        // До первого кадра страницы состояния ещё нет — рисуем плейсхолдер
        // цветом UA (`::placeholder` = currentColor 54 %)
        None => box_
            .text_color({
                let mut c = rgba(p.text_primary);
                c.a = 0.54;
                c
            })
            .child("Sample input")
            .into_any_element(),
    }
}
