//! Части панели логов: поле фильтра, кнопки, отбор строк.

use crate::colors::rgba;
use crate::ui::icon::ui_icon;
use crate::ui::pane::{self, BUTTON, Face};
use gpui::prelude::*;
use gpui::{AnyElement, Entity, div, px};
use gpui_component::input::{Input, InputState};
use gpui_component::{Sizable as _, Size};
use kamin_metrics as m;
use kamin_theme::Palette;

/// Инпут фильтра в тулбаре.
pub fn filter_input(input: &Entity<InputState>, focused: bool, p: &Palette) -> AnyElement {
    pane::field(focused, p)
        .flex_1()
        .child(
            ui_icon("search", 14.0)
                .flex_shrink_0()
                .text_color(rgba(p.text_muted)),
        )
        .child(
            div().flex_1().min_w(px(0.)).child(
                Input::new(input)
                    .appearance(false)
                    .px(px(0.0))
                    .with_size(Size::Size(px(m::FS_LINE / 0.875))),
            ),
        )
        .into_any_element()
}
/// Кнопка тулбара.
pub fn tool_btn(
    id: &'static str,
    icon: &str,
    tip: &'static str,
    enabled: bool,
    p: &Palette,
    on_click: impl Fn(&mut gpui::App) + 'static,
) -> AnyElement {
    pane::button(id, icon, tip, BUTTON, Face::of(enabled), p, on_click)
}
/// Матч строки фильтру (case-insensitive; пустой фильтр = всё).
pub fn matches(line: &str, filter: &str) -> bool {
    crate::text_filter::Query::new(filter).matches([line])
}
/// «all» → «All» (аналог `text-transform: capitalize`).
pub fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}
