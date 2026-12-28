//! The Style window: themes, file icons and the picture behind the program. Its
//! second page holds all themes.

mod background;
mod cards;
mod packs;

use crate::backdrop::{Hsv, Look};
use crate::colors::rgba;
use crate::events::{CzEvent, StyleEvent};
use crate::host_link::ShellEvent;
use crate::probe::registry::bounds_of;
use crate::theme::catalog::{IconPack, Sample, Theme};
use crate::ui::activate::Activate;
use crate::ui::focus_ring::focusable;
use crate::ui::icon::ui_icon;
use crate::ui::motion::turn::turning;
use crate::ui::popover::menu::{Menu, head, icon_button};
use crate::ui::popover::place::{Place, Width};
use crate::ui::popover::placement::Side;
use crate::ui::popover::sheet::{RADIUS, Sheet};
use gpui::prelude::*;
use gpui::{AnyElement, Entity, RenderImage, SharedString, div, px};
use gpui_component::Sizable;
use gpui_component::input::{Input, InputState};
use kamin_metrics as m;
use kamin_theme::Palette;
use smol::channel::Sender;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

const WIDTH: f32 = 404.0;
/// Between the edge of the window and what stands in it.
const PAD: f32 = 16.0;
const NAME: &str = "style-window";

/// What the window shows.
pub(crate) struct View<'a> {
    pub(crate) themes: &'a [Theme],
    /// The ids on the first page.
    pub(crate) recent: &'a [String],
    pub(crate) worn: &'a str,
    pub(crate) follows_system: bool,
    pub(crate) dark: bool,
    pub(crate) samples: &'a HashMap<String, Sample>,
    pub(crate) packs: &'a [IconPack],
    pub(crate) icons: &'a str,
    pub(crate) pack_samples: &'a HashMap<String, Vec<PathBuf>>,
    pub(crate) look: &'a Look,
    pub(crate) picked: (usize, Hsv),
    pub(crate) own_photo: Option<&'a Arc<RenderImage>>,
    pub(crate) all: bool,
    pub(crate) find: Option<&'a Entity<InputState>>,
    pub(crate) query: &'a str,
}

/// Colours and the way to the program for the parts.
#[derive(Clone, Copy)]
struct Pen<'a> {
    p: &'static Palette,
    tx: &'a Sender<ShellEvent>,
}

impl Pen<'_> {
    fn does(self, event: ShellEvent) -> impl Fn(&mut gpui::Window, &mut gpui::App) + 'static {
        let tx = self.tx.clone();
        move |_, _| {
            let _ = tx.try_send(event.clone());
        }
    }

    fn styles(self, event: StyleEvent) -> impl Fn(&mut gpui::Window, &mut gpui::App) + 'static {
        self.does(ShellEvent::Style(event))
    }
}

pub(crate) fn style_window(view: &View, tx: &Sender<ShellEvent>) -> AnyElement {
    let p = kamin_theme::current_on_glass();
    let pen = Pen { p, tx };
    let page = if view.all {
        all_themes(view, pen)
    } else {
        first_page(view, pen)
    };
    let place = Place::by("style", [0.0, 900.0, 300.0, 42.0], Side::Right, 10.0);
    Sheet::new(NAME, place, Width::Of(WIDTH), p)
        .child(turning("style-page", usize::from(view.all), RADIUS, page))
        .into_any_element()
}

fn first_page(view: &View, pen: Pen) -> gpui::Div {
    let count = view.themes.len();
    let label = heading("Theme", pen).when(count > view.recent.len(), |row| {
        row.child(all_button(count, pen))
    });
    let recent = (view.recent.iter())
        .filter_map(|id| view.themes.iter().find(|theme| theme.id == *id))
        .map(|theme| cards::card(theme, view, pen));
    let body = div()
        .id("style-body")
        .min_h(px(0.0))
        .pb(px(14.0))
        .flex()
        .flex_col()
        .overflow_y_scroll()
        .child(label)
        .child(cards::grid().children(recent))
        .child(heading("File icons", pen))
        .child(packs::packs(view, pen))
        .child(more("More themes and icons in Extensions", pen))
        .child(heading("Background", pen))
        .children(background::background(view, pen))
        .child(background::panels(pen));
    let top = head("Style", pen.p)
        .child(system_button(view, pen))
        .child(close(pen));
    div()
        .min_h(px(0.0))
        .flex()
        .flex_col()
        .child(top)
        .child(body)
}

fn all_themes(view: &View, pen: Pen) -> gpui::Div {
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

fn heading(text: &'static str, pen: Pen) -> gpui::Div {
    const SIZE: f32 = 11.0;
    div()
        .flex_shrink_0()
        .h(px(30.0))
        .mt(px(4.0))
        .px(px(PAD))
        .flex()
        .items_center()
        .justify_between()
        .text_size(px(SIZE))
        .font_weight(gpui::FontWeight(560.0))
        .letter_spacing(px(SIZE * 0.075))
        .text_color(rgba(pen.p.glass.ink_3))
        .child(text)
}

/// A button with a few words. `on`: what it switches is on.
fn word_button(id: &'static str, on: bool, pen: Pen) -> gpui::Stateful<gpui::Div> {
    let g = &pen.p.glass;
    let fill = rgba(if on { g.fill_2 } else { g.fill });
    div()
        .id(id)
        .flex_shrink_0()
        .flex()
        .items_center()
        .cursor_pointer()
        .when(on, |button| button.bg(fill))
        .hover(move |s| s.bg(fill))
}

fn all_button(count: usize, pen: Pen) -> AnyElement {
    let (ink, accent) = (rgba(pen.p.glass.ink_2), rgba(pen.p.accent_primary));
    let button = word_button("style-all-themes", false, pen)
        .h(px(26.0))
        .pl(px(9.0))
        .pr(px(5.0))
        .mr(px(-6.0))
        .gap(px(3.0))
        .rounded(px(m::RADIUS_SM))
        .text_size(px(m::FS_XS))
        .letter_spacing(px(0.0))
        .text_color(ink)
        .on_press(pen.styles(StyleEvent::AllThemes(true)))
        .child(SharedString::from(format!("All {count}")))
        .child(ui_icon("chevron-right", 14.0).text_color(ink));
    focusable(button, "style-all-themes", m::RADIUS_SM, accent).into_any_element()
}

fn system_button(view: &View, pen: Pen) -> AnyElement {
    let on = view.follows_system;
    let g = &pen.p.glass;
    let ink = rgba(if on { g.ink } else { g.ink_3 });
    let next = match (on, view.dark) {
        (false, _) => "system",
        (true, true) => "dark",
        (true, false) => "light",
    };
    let button = word_button("style-system", on, pen)
        .h(px(30.0))
        .px(px(11.0))
        .gap(px(7.0))
        .rounded(px(9.0))
        .text_color(ink)
        .tooltip(crate::ui::tooltip::tooltip(
            "Dark and light together with the system",
        ))
        .on_press(pen.styles(StyleEvent::Brightness(next)))
        .child(ui_icon("contrast", 14.0).text_color(ink))
        .child("System");
    focusable(button, "style-system", 9.0, rgba(pen.p.accent_primary)).into_any_element()
}

fn close(pen: Pen) -> AnyElement {
    let act = pen.does(ShellEvent::ToggleStyleWindow);
    icon_button("style-close", "x", "Close", false, pen.p, act)
}

/// The row that leads to the extensions.
fn more(text: &'static str, pen: Pen) -> gpui::Div {
    let list = Menu::new("style-more");
    let open = ShellEvent::Cz(CzEvent::OpenCustomizePanel("extensions"));
    let (go, shut) = (pen.does(open), pen.does(ShellEvent::ToggleStyleWindow));
    let row = (list.item("style-extensions", text).icon("blocks"))
        .leads_on(false)
        .press(move |window, cx| {
            shut(window, cx);
            go(window, cx);
        });
    list.strip
        .around(row)
        .flex_shrink_0()
        .mx(px(8.0))
        .mt(px(8.0))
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

/// The line around what is chosen, `gap` away from it.
fn chosen_line(radius: f32, gap: f32, pen: Pen) -> impl IntoElement {
    div()
        .absolute()
        .inset(px(-gap - 2.0))
        .rounded(px(radius + gap + 2.0))
        .border_2()
        .border_color(rgba(pen.p.glass.ink))
}
