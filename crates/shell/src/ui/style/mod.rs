//! The Style window: themes, file icons and the picture behind the program. Its
//! second page holds all themes.

mod all;
mod background;
mod cards;
mod packs;
mod picker;
mod size;
mod tiles;

use crate::backdrop::{Hsv, Look};
use crate::colors::rgba;
use crate::events::{CzEvent, StyleEvent};
use crate::host_link::ShellEvent;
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
use gpui_component::input::InputState;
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
/// Opens the window where there is no sidebar.
pub(crate) const STRIP_BUTTON: &str = "style-strip";

/// What the window shows.
pub(crate) struct View<'a> {
    /// Opened from the strip at the top.
    pub(crate) from_strip: bool,
    pub(crate) themes: &'a [Theme],
    /// The ids on the first page.
    pub(crate) recent: &'a [String],
    pub(crate) worn: &'a str,
    pub(crate) follows_system: bool,
    pub(crate) size: u16,
    pub(crate) windows_size: u16,
    pub(crate) automatic: bool,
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
        all::all_themes(view, pen)
    } else {
        first_page(view, pen)
    };
    let place = if view.from_strip {
        Place::below(STRIP_BUTTON, [900.0, 14.0, 36.0, 36.0])
    } else {
        Place::by("style", [0.0, 900.0, 300.0, 42.0], Side::Right, 10.0)
    };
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
        .when(cfg!(windows), |page| page.child(size::control(view, pen)))
        .child(body)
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

/// How far the line around what is chosen reaches out when it is `gap` away.
const fn line_reach(gap: f32) -> f32 {
    gap + 2.0
}

/// The line around what is chosen, `gap` away from it.
fn chosen_line(radius: f32, gap: f32, pen: Pen) -> impl IntoElement {
    div()
        .absolute()
        .inset(px(-line_reach(gap)))
        .rounded(px(radius + line_reach(gap)))
        .border_2()
        .border_color(rgba(pen.p.glass.ink))
}
