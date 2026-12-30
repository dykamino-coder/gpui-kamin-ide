//! Полоса поиска по терминалу: запрос, регистр, счётчик, выше и ниже.

use crate::ui::pane::{self, Face, INLINE};
use gpui::prelude::*;
use gpui::{App, Context, Entity, Window, div, px};
use gpui_component::Sizable as _;
use gpui_component::input::{Enter, Escape, Input, InputState};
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
        let run = cx.listener(move |this, _: &(), _, cx| this.term_find_step(up, cx));
        pane::action(
            id,
            icon,
            tip,
            INLINE,
            Face::of(find.total != 0),
            p,
            move |w, cx| run(&(), w, cx),
        )
    };
    let close = cx.listener(|this, _: &(), window, cx| this.term_find_close(window, cx));
    let case = cx.listener(|this, _: &(), _, cx| this.term_find_case(cx));
    let mode = if find.case { Face::On } else { Face::Plain };
    div()
        .id("term-find")
        .key_context("TerminalFind")
        .occlude()
        .on_action(cx.listener(|this, enter: &Enter, _, cx| this.term_find_step(!enter.shift, cx)))
        .on_action(cx.listener(|this, _: &Escape, window, cx| this.term_find_close(window, cx)))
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
        .bg(rgba(p.bg_surface))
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
                    .suffix(pane::action(
                        "term-find-case",
                        "case-sensitive",
                        "Match case",
                        INLINE,
                        mode,
                        p,
                        move |w, cx| case(&(), w, cx),
                    )),
            ),
        )
        .child(div().min_w(px(80.0)).whitespace_nowrap().child(count(find)))
        .child(step(
            "term-find-up",
            "chevron-up",
            "Previous match (Enter)",
            true,
            cx,
        ))
        .child(step(
            "term-find-down",
            "chevron-down",
            "Next match (Shift+Enter)",
            false,
            cx,
        ))
        .child(pane::action(
            "term-find-close",
            "x",
            "Close (Escape)",
            INLINE,
            Face::Plain,
            p,
            move |w, cx| close(&(), w, cx),
        ))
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
