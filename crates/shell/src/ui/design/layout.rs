//! Каркас панели: секция, блок и блок с подсказкой.

use crate::colors::rgba;
use gpui::prelude::*;
use gpui::{AnyElement, div, px};
use kamin_metrics as m;
use kamin_theme::Palette;

pub(crate) fn section(
    title: &'static str,
    subtitle: &'static str,
    body: AnyElement,
    p: &Palette,
) -> AnyElement {
    div()
        .flex()
        .flex_col()
        .gap(px(m::SPACE_3))
        .child(
            div()
                .flex()
                .flex_col()
                .gap(px(2.0))
                .child(
                    div()
                        .text_size(px(m::FS_LG))
                        .font_weight(gpui::FontWeight::SEMIBOLD)
                        .text_color(rgba(p.text_primary))
                        .child(title),
                )
                .child(
                    div()
                        .text_size(px(m::FS_SM))
                        .line_height(px(m::FS_SM * 1.3))
                        .text_color(rgba(p.text_muted))
                        .child(subtitle),
                ),
        )
        .child(
            div()
                .border_1()
                .border_color(rgba(p.line))
                .rounded(px(14.0))
                .p(px(m::SPACE_5))
                .child(body),
        )
        .into_any_element()
}

/// A sample under its name.
pub(crate) fn block(label: &'static str, body: AnyElement, p: &Palette) -> AnyElement {
    block_hint(label, None, body, p)
}

/// The same with a few words about it.
pub(crate) fn block_hint(
    label: &'static str,
    hint: Option<&'static str>,
    body: AnyElement,
    p: &Palette,
) -> AnyElement {
    div()
        .flex()
        .flex_col()
        .gap(px(m::SPACE_2))
        .child(
            div()
                .text_size(px(m::FS_TAB))
                .font_weight(gpui::FontWeight::MEDIUM)
                .text_color(rgba(p.text_secondary))
                .child(label),
        )
        .when_some(hint, |d, h| {
            d.child(
                div()
                    .mb(px(m::SPACE_1))
                    .text_size(px(m::FS_XS))
                    .line_height(px(m::FS_XS * 1.3))
                    .text_color(rgba(p.text_muted))
                    .child(h),
            )
        })
        // `.compInline` — тело блока всегда flex-wrap-ряд с gap space-2;
        // без него одиночный ребёнок (меню, дерево) растягивался колонкой
        // на всю ширину панели
        .child(div().flex().flex_wrap().gap(px(m::SPACE_2)).child(body))
        .into_any_element()
}
