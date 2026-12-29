//! The second page of the Style window: all themes, with a search.

use super::{NAME, PAD, Pen, View, cards, close, heading, more};
use crate::colors::rgba;
use crate::events::StyleEvent;
use crate::probe::registry::bounds_of;
use crate::theme::catalog::Theme;
use crate::ui::icon::ui_icon;
use crate::ui::popover::menu::{head, icon_button};
use gpui::prelude::*;
use gpui::{Entity, div, px};
use gpui_component::Sizable;
use gpui_component::input::{Input, InputState};
use kamin_metrics as m;

pub(super) fn all_themes(view: &View, pen: Pen) -> gpui::Div {
    let query = view.query.trim().to_lowercase();
    let found = |dark: bool| -> Vec<&Theme> {
        (view.themes.iter())
            .filter(|theme| theme.dark == dark)
            .filter(|theme| {
                let text = format!("{} {}", theme.name, theme.from).to_lowercase();
                query.split_whitespace().all(|word| text.contains(word))
            })
            .collect()
    };
    let groups = [("Dark", found(true)), ("Light", found(false))];
    let nothing = groups.iter().all(|(_, themes)| themes.is_empty());
    let list = div()
        .id("style-all")
        .flex_1()
        .min_h(px(0.0))
        .pb(px(14.0))
        .flex()
        .flex_col()
        .overflow_y_scroll()
        .when(nothing, |list| list.child(no_theme(pen)))
        .children(
            groups
                .into_iter()
                .filter(|(_, t)| !t.is_empty())
                .map(|(name, themes)| {
                    let label = heading(name, pen).child(themes.len().to_string());
                    let cards = themes.iter().map(|theme| cards::card(theme, view, pen));
                    div()
                        .flex_shrink_0()
                        .child(label)
                        .child(cards::grid().children(cards))
                }),
        );
    let back = icon_button(
        "style-back",
        "chevron-left",
        "Back to Style",
        false,
        pen.p,
        pen.styles(StyleEvent::AllThemes(false)),
    );
    let top = div()
        .flex_shrink_0()
        .flex()
        .items_center()
        .pl(px(8.0))
        .child(back)
        .child(head("Themes", pen.p).flex_1().pl(px(6.0)).child(close(pen)));
    // As high as the page it was turned from.
    let height = bounds_of(NAME).map(|[.., h]| h);
    div()
        .min_h(px(0.0))
        .when_some(height, |page, height| page.h(px(height)))
        .flex()
        .flex_col()
        .child(top)
        .children(view.find.map(|input| find(input, pen)))
        .child(list)
        .child(more("More themes in Extensions", pen).mb(px(8.0)))
}

fn find(input: &Entity<InputState>, pen: Pen) -> impl IntoElement {
    let g = &pen.p.glass;
    div()
        .flex_shrink_0()
        .h(px(36.0))
        .mx(px(PAD))
        .mb(px(4.0))
        .px(px(12.0))
        .flex()
        .items_center()
        .gap(px(9.0))
        .rounded(px(10.0))
        .bg(rgba(g.field))
        .text_color(rgba(g.ink))
        .child(ui_icon("search", 14.0).text_color(rgba(g.ink_3)))
        .child(
            div().flex_1().min_w(px(0.0)).child(
                Input::new(input)
                    .appearance(false)
                    .with_size(gpui_component::Size::Size(px(m::FS_LINE / 0.875)))
                    .px_0()
                    .py_0(),
            ),
        )
}

fn no_theme(pen: Pen) -> impl IntoElement {
    div()
        .px(px(24.0))
        .py(px(28.0))
        .flex()
        .justify_center()
        .text_center()
        .text_color(rgba(pen.p.glass.ink_3))
        .child("No theme with this name. Look for it in Extensions.")
}
