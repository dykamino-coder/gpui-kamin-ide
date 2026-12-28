//! Полоса поиска по терминалу: запрос, регистр, счётчик, выше и ниже.

use gpui::prelude::*;
use gpui::{App, Context, Entity, Window, div, px};
use gpui_component::button::{Button, ButtonVariants as _};
use gpui_component::input::{Enter, Escape, Input, InputState};
use gpui_component::{Disableable as _, IconName, Selectable as _, Sizable as _};
use kamin_metrics as m;
use kamin_theme::Palette;

use crate::colors::rgba;
use crate::root::RootView;
use crate::term::search::Find;

fn count(find: &Find) -> String {
    match (find.place, find.total) {
        _ if find.query.is_empty() => String::new(),
        (_, 0) => "No results".into(),
        (0, total) => format!("{total} found"),
        (place, total) => format!("{place} of {total}"),
    }
}

pub(crate) fn term_find(
    find: &Find,
    input: &Entity<InputState>,
    // The height of the toolbar it stands under
    under: f32,
    p: &Palette,
    cx: &mut Context<RootView>,
) -> impl IntoElement + use<> {
    let step = |id: &'static str, icon, tip: &'static str, up: bool, cx: &mut Context<RootView>| {
        Button::new(id)
            .xsmall()
            .ghost()
            .icon(icon)
            .tooltip(tip)
            .disabled(find.total == 0)
            .on_click(cx.listener(move |this, _, _, cx| this.term_find_step(up, cx)))
    };
    let close = |this: &mut RootView, window: &mut Window, cx: &mut Context<RootView>| {
        this.term_find_close(window, cx);
    };
    div()
        .id("term-find")
        .key_context("TerminalFind")
        .occlude()
        .on_action(cx.listener(|this, enter: &Enter, _, cx| this.term_find_step(!enter.shift, cx)))
        .on_action(cx.listener(move |this, _: &Escape, window, cx| close(this, window, cx)))
        .absolute()
        .top(px(under + 6.0))
        .right(px(22.0))
        .max_w_full()
        .flex()
        .items_center()
        .gap(px(m::SPACE_1))
        .p(px(m::SPACE_1))
        .rounded(px(m::RADIUS_MD))
        .border_1()
        .border_color(rgba(p.bg_overlay))
        .bg(rgba(kamin_theme::current_palette().bg_surface))
        .shadow_md()
        .text_size(px(m::FS_SM))
        .text_color(rgba(p.text_secondary))
        .child(crate::probe::registry::probe_area("term-find"))
        .child(
            div().w(px(190.0)).min_w(px(90.0)).child(
                Input::new(input)
                    .focus_bordered(false)
                    .small()
                    .shadow_none()
                    .suffix(
                        Button::new("term-find-case")
                            .xsmall()
                            .compact()
                            .text()
                            .icon(IconName::CaseSensitive)
                            .tooltip("Match case")
                            .selected(find.case)
                            .toggled(find.case)
                            .on_click(cx.listener(|this, _, _, cx| this.term_find_case(cx))),
                    ),
            ),
        )
        .child(div().min_w(px(80.0)).whitespace_nowrap().child(count(find)))
        .child(step(
            "term-find-up",
            IconName::ChevronUp,
            "Previous match (Enter)",
            true,
            cx,
        ))
        .child(step(
            "term-find-down",
            IconName::ChevronDown,
            "Next match (Shift+Enter)",
            false,
            cx,
        ))
        .child(
            Button::new("term-find-close")
                .xsmall()
                .ghost()
                .icon(IconName::Close)
                .tooltip("Close (Escape)")
                .on_click(cx.listener(move |this, _, window, cx| close(this, window, cx))),
        )
}

/// Поле запроса: выделенное одной строкой становится запросом.
pub(crate) fn query_input(
    seed: Option<String>,
    window: &mut Window,
    cx: &mut App,
) -> Entity<InputState> {
    cx.new(|cx| {
        let mut input = InputState::new(window, cx).placeholder("Find in terminal");
        if let Some(seed) = seed {
            input.set_value(seed, window, cx);
        }
        input
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_counter_says_what_is_known() {
        let at = |query: &str, place, total| {
            let mut find = Find::default();
            find.query = query.into();
            (find.place, find.total) = (place, total);
            count(&find)
        };
        assert_eq!(at("", 0, 0), "");
        assert_eq!(at("x", 0, 0), "No results");
        assert_eq!(at("x", 0, 4), "4 found");
        assert_eq!(at("x", 2, 4), "2 of 4");
    }
}
